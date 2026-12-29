"""Офлайн-проверка и подпись пакетов Android. Не вызывает API публикации."""

import argparse
import getpass
import hashlib
import json
import os
from pathlib import Path
import re
import ssl
import subprocess
import sys
import tempfile
from zipfile import BadZipFile

from verify import ELF_MACHINES, inspect, match, require, run, sha256


def options():
    """Один запуск обрабатывает один канал и один исходный файл.
    В CI ограничиваем подпись заранее закреплённым сертификатом и версией.
    """
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["check", "sign", "verify"])
    parser.add_argument("channel", choices=["rustore", "github", "play"])
    parser.add_argument("file", type=Path)
    parser.add_argument("--version", help="Ожидаемая версия Qt, например 0.3.22")
    parser.add_argument("--abi", choices=ELF_MACHINES, default="arm64-v8a")
    parser.add_argument("--release-manifest", type=Path, help="Ожидаемая опись общего выпуска")
    parser.add_argument("--out", type=Path, help="Новая папка для подписанного результата")
    parser.add_argument("--keystore", type=Path)
    parser.add_argument("--alias", default="grigdesk")
    parser.add_argument("--create-key", action="store_true", help="Первый локальный выпуск, новый PKCS12")
    parser.add_argument("--certificate", default=os.environ.get("QT_CERT_SHA256", ""))
    args = parser.parse_args()
    require(args.file.is_file(), "Нет файла пакета")
    if args.action == "verify":
        require(args.channel == "github" and args.version and args.certificate,
                "Проверка подписанного APK требует канал GitHub, версию и сертификат")
    if args.action == "sign":
        require(args.out and args.keystore, "Для подписи укажите --keystore и --out")
        require(not args.out.exists(), "Укажите новый каталог результата")
        require(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}", args.alias), "Проверьте псевдоним")
        if os.environ.get("CI"):
            require(not args.create_key and args.version and args.certificate,
                    "CI требует готовый ключ, ожидаемый сертификат и версию")
    return args


def key_environment(args):
    """Пароли не передаются в аргументах. Для существующего ключа ошибка
    открытия никогда не приводит к генерации замены.
    """
    env = os.environ.copy()
    password = env.get("QT_STORE_PASSWORD")
    if not password:
        require(sys.stdin.isatty(), "Задайте QT_STORE_PASSWORD или запустите в терминале")
        password = getpass.getpass("Пароль хранилища: ")
        if args.create_key:
            require(password == getpass.getpass("Повторите пароль: "), "Пароли различаются")
    require(password, "Пустой пароль")
    env["QT_STORE_PASSWORD"] = password
    env["QT_KEY_PASSWORD"] = env.get("QT_KEY_PASSWORD") or password
    return env


def prepare_key(args, env):
    """Новый ключ создаёт только владелец, явно указав свободный путь.
    Отпечаток извлекаем из сертификата фактически выбранной записи.
    """
    key = args.keystore.resolve()
    common = ("-keystore", key, "-alias", args.alias, "-storepass:env", "QT_STORE_PASSWORD")
    if args.create_key:
        require(not args.keystore.is_symlink() and not key.exists(), "Хранилище уже существует")
        git = (path / ".git" for path in key.parents)
        require(not any(p.is_file() or (p / "HEAD").is_file() for p in git), "Храните ключ вне Git")
        require(not key.is_relative_to(args.file.resolve().parent), "Храните ключ отдельно от пакета")
        require(len(env["QT_STORE_PASSWORD"]) >= 6, "Пароль PKCS12 должен содержать минимум 6 символов")
        require(env["QT_STORE_PASSWORD"].isascii() and env["QT_STORE_PASSWORD"].isprintable(),
                "Для нового ключа используйте латинские буквы, цифры и знаки ASCII")
        require(env["QT_KEY_PASSWORD"] == env["QT_STORE_PASSWORD"], "Для PKCS12 нужен один пароль")
        key.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        run("keytool", "-genkeypair", "-storetype", "PKCS12", "-keyalg", "RSA", "-keysize", "4096",
            "-validity", "10000", "-dname", "CN=GrigDesk Android", *common, env=env)
        print("Сохраните резервную копию ключа и пароль отдельно. Повторно ключ не создавайте.")
    require(key.is_file(), "Укажите существующее хранилище")
    cert = run("keytool", "-exportcert", *common, env=env)
    fingerprint = hashlib.sha256(cert).hexdigest()
    pin = args.certificate.replace(":", "").strip().lower()
    require(not args.certificate or pin == fingerprint, "Ключ отличается от закреплённого сертификата")
    return fingerprint


def sign_apk(args, output, env):
    """Проверяем подпись тем же инструментом, который использует Android.
    Одновременно отсеиваем случайно выбранное отладочное хранилище.
    """
    run("apksigner", "sign", "--ks", args.keystore, "--ks-key-alias", args.alias,
        "--ks-pass", "env:QT_STORE_PASSWORD", "--key-pass", "env:QT_KEY_PASSWORD",
        "--v4-signing-enabled", "false", "--out", output, args.file, env=env)
    return apk_certificate(output)


def apk_certificate(file):
    """Проверяем сами байты APK как при подписи, так и на чистом раннере.
    Отпечатку стороннего файла с описанием пакета здесь не доверяем.
    """
    report = run("apksigner", "verify", "--verbose", "--print-certs", file).decode()
    require("Android Debug" not in report and "Number of signers: 1" in report.splitlines(),
            "Проверьте подпись APK")
    return match(r"^Signer #1 certificate SHA-256 digest: ([a-f0-9]{64})$", report)


def sign_bundle(args, output, env):
    """Подписываем AAB ключом загрузки Google Play. Прямо в магазин
    подписанный файл этот инструмент не отправляет.
    """
    store = ("-keystore", args.keystore, "-storepass:env", "QT_STORE_PASSWORD")
    run("jarsigner", *store, "-keypass:env", "QT_KEY_PASSWORD", "-signedjar", output,
        args.file, args.alias, env=env)
    run("jarsigner", "-verify", "-strict", *store, output, args.alias, env=env)
    cert = run("keytool", "-printcert", "-rfc", "-jarfile", output).decode()
    require(cert.count("BEGIN CERTIFICATE") == 1, "Неожиданный набор сертификатов AAB")
    pem = match(r"(-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----)", cert)
    return hashlib.sha256(ssl.PEM_cert_to_DER_cert(pem)).hexdigest()


def sign(args, info):
    """Помещаем только перепроверенные файлы в новую папку. Все временные
    данные расположены рядом с результатом, отдельно от ключей.
    """
    env = key_environment(args)
    fingerprint = prepare_key(args, env)
    name = f"grigdesk-qt-{info['version']}-{args.channel}{args.file.suffix}"
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=args.out.parent) as stage:
        directory = Path(stage)
        output = directory / name
        signer = sign_bundle if args.channel == "play" else sign_apk
        require(signer(args, output, env) == fingerprint, "Сертификат подписанного файла не совпадает")
        checked = inspect(output, args.channel, args.version, args.abi, args.release_manifest)
        require(checked == info, "Состав пакета изменился")
        info.update(file=name, sha256=sha256(output), certificateSha256=fingerprint,
                    size=output.stat().st_size)
        (directory / "metadata.json").write_text(json.dumps(info, indent=2) + "\n", encoding="utf-8")
        (directory / "SHA256SUMS").write_text(f"{info['sha256']}  {name}\n", encoding="utf-8")
        directory.rename(args.out)
    print(f"Готово: {args.out / name}")


def main():
    """Проверяем вход до доступа к ключу. На ошибке непроверенный файл
    никогда не попадает в каталог выпуска.
    """
    os.umask(0o077)
    args = options()
    info = inspect(args.file, args.channel, args.version, args.abi, args.release_manifest)
    if args.action == "sign":
        sign(args, info)
    elif args.action == "verify":
        fingerprint = apk_certificate(args.file)
        require(fingerprint == args.certificate.replace(":", "").strip().lower(),
                "Сертификат APK не совпадает с закреплённым")
        info.update(certificateSha256=fingerprint, sha256=sha256(args.file))
    print(json.dumps(info, indent=2))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, OSError, BadZipFile, subprocess.SubprocessError) as error:
        sys.exit(f"Пакет не принят. {error}")
