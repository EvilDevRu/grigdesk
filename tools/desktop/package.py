"""Нативные установщики GrigDesk для Windows x64 и двух архитектур Mac."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tempfile
import time

from backend import ROOT, sign_mac, stage, target
from verify import check_manifest, verify


HERE = Path(__file__).resolve().parent
MODES = ("local", "remote", "server")
MAINTENANCE = ("update", "repair", "change", "uninstall", "purge")
MESSAGES = (*MAINTENANCE, *MODES, "manage", "cancel", "install", "chooseMode", "installTitle",
            "closeFirst", "purgeConfirm", "removed", "purged",
            "removeConfirm", "failed", "busy", "unknownFiles", "unsafeProfile", "matchingRelease",
            "modeChangeNotice", "nativePurge", "olderRelease",
            "profileSettings", "removeButton", "notConfirmed", "partialPurge",
            "selectOperation", "profileShared", "sameMode", "continueButton", "invalid", "integrity")


def installer_texts():
    """Оба нативных мастера получают переводы из тех же каталогов, что и Linux.
    Отсутствие хотя бы одной надписи прерывает сборку до подписи пакета.
    """
    translations = {}
    for language in ("ru", "en"):
        source = ROOT / "shared/i18n/assets/locales" / language / "installer.json"
        messages = json.loads(source.read_text(encoding="utf-8"))
        translations[language] = {key: messages[key] for key in MESSAGES}
    return translations


def windows_messages(work):
    """Включаем в секцию CustomMessages только однострочные подписи мастера.
    Не даём переводу образовать новую секцию или директиву препроцессора.
    """
    lines = []
    for language, messages in installer_texts().items():
        for key, value in messages.items():
            if not value or len(value.splitlines()) != 1 or "{#" in value:
                raise ValueError(f"Недопустимый перевод {language}/{key}")
            lines.append(f"{language}.gd_{key}={value}")
    (work / "messages.isl").write_text("\n".join(lines) + "\n", encoding="utf-8-sig")


def run(*args, **kwargs):
    subprocess.run(args, check=True, **kwargs)


def build_qt(work, qt):
    """Qt и Go собираются компилятором машины выпуска.
    Из Qt SDK берём также средства поиска QML-модулей и системных плагинов.
    """
    build = work / "qt"
    os.environ["PATH"] = str(qt / "bin") + os.pathsep + os.environ["PATH"]
    args = ["cmake", "-S", ROOT / "client", "-B", build, "-G", "Ninja",
            "-DCMAKE_BUILD_TYPE=Release", f"-DCMAKE_PREFIX_PATH={qt}", "-DGRIGDESK_KSYNTAX=OFF"]
    if "GRIGDESK_RELEASE_VERSION" in os.environ:
        args.append("-DGRIGDESK_DESKTOP_VERSION=" + os.environ["GRIGDESK_RELEASE_VERSION"])
    if sys.platform == "win32":
        args.extend(["-DCMAKE_C_COMPILER=gcc", "-DCMAKE_CXX_COMPILER=g++"])
    else:
        args.append("-DCMAKE_OSX_DEPLOYMENT_TARGET=15.0")
    run(*args)
    if sys.platform == "win32":
        run("cmake", "--build", build, "--target", "qt_windows_drafts_test", "--parallel", "3")
        run(build / "qt_windows_drafts_test.exe", timeout=30)
    run("cmake", "--build", build, "--target", "grigdesk-qt", "--parallel", "3")
    return build


def sign_windows(file, rehearsal):
    """Подписываем приложение и установщик сертификатом издателя из личного хранилища.
    На проверку подписи передаётся готовый файл, без повторной сборки.
    """
    store = os.environ.get("GRIGDESK_WINDOWS_THUMBPRINT")
    if not store:
        raise ValueError("Сертификат Windows не выбран")
    kit = Path(os.environ["ProgramFiles(x86)"]) / "Windows Kits/10/bin"
    tool = sorted(kit.glob("10.*/x64/signtool.exe"))[-1]
    timestamp = [] if rehearsal else ["/td", "SHA256", "/tr", "http://timestamp.digicert.com"]
    run(tool, "sign", "/sha1", store, "/fd", "SHA256", *timestamp, file)
    if not rehearsal:
        run(tool, "verify", "/pa", file)


def setup_rejection(report):
    """Ищем причину отказа подготовки по точным сообщениям из обоих переводов.
    Полный журнал Inno содержит пути машины и остаётся во временной папке.
    """
    if not report.is_file():
        return None

    reasons = {value: key for messages in installer_texts().values() for key, value in messages.items()}
    with report.open(encoding="utf-8-sig", errors="replace") as log:
        for line in log:
            _, marker, text = line.partition("PrepareToInstall failed: ")
            if marker:
                return reasons.get(text.strip())
    return None


def windows_setup(installer, folder, *options, expect_busy=False):
    """Для каждой команды создаём собственный журнал, чтобы не принять прежний отказ.
    Код 7 означает разные причины. Только тест занятого файла ожидает конкретный отказ.
    """
    with tempfile.TemporaryDirectory(dir=folder.parent) as temp:
        report = Path(temp) / "setup.log"
        try:
            run(installer, "/VERYSILENT", "/NORESTART", "/SUPPRESSMSGBOXES", "/SP-",
                f"/DIR={folder}", f"/LOG={report}", *options, timeout=180)
        except subprocess.CalledProcessError as error:
            reason = setup_rejection(report) if error.returncode == 7 else None
            if expect_busy and reason == "busy":
                return
            if reason:
                print(f"Inno Setup — {reason}", file=sys.stderr)
            raise

    if expect_busy:
        raise ValueError("Установщик продолжил работу при занятом файле сервера")


def verify_windows_maintenance(installer, work):
    """Испытываем последнее зарегистрированное приложение в папке сборки.
    Посторонний файл и данные сохраняются даже после штатного удаления.
    """
    folder = work / "install server"
    entry = folder / "backend/server/desktop.cjs"
    extra = folder / "user-file.txt"
    extra.write_bytes(b"keep")
    entry.unlink()
    windows_setup(installer, folder, "/MANAGE=repair", "/TYPE=remote")
    if not entry.is_file() or (folder / "client").exists():
        raise ValueError("Восстановление изменило компоненты сервера")
    windows_setup(installer, folder, "/MANAGE=update")
    verify(folder, "server", work / "updated" / "data")

    # Держим файл открытым дольше всего окна ожидания. После отказа прежний сервер
    # должен остаться целым, а та же смена компонентов с закрытым файлом — пройти.
    with (folder / "backend/runtime/node/bin/node.exe").open("rb"):
        windows_setup(installer, folder, "/MANAGE=change", "/TYPE=remote", expect_busy=True)
    check_manifest(folder / "backend")

    windows_setup(installer, folder, "/MANAGE=change", "/TYPE=remote")
    verify(folder, "remote", work / "changed" / "data")
    uninstaller, = folder.glob("unins???.exe")
    run(uninstaller, "/VERYSILENT", "/NORESTART", "/SUPPRESSMSGBOXES", timeout=180)
    if (folder / "client").exists() or (folder / "backend").exists() or extra.read_bytes() != b"keep":
        raise ValueError("Ошибка удаления программы по журналу Inno Setup")


def windows(work, qt, build, output, version, signed, rehearsal):
    """Inno Setup собирает один EXE с тремя вариантами установки.
    Проверяем каждую комбинацию в собственной папке без запуска из меню.
    """
    client = work / "client"
    client.mkdir()
    exe = client / "GrigDesk.exe"
    library = client / "libgrigdesk_core.dll"
    shutil.copyfile(build / exe.name, exe)
    shutil.copyfile(build / library.name, library)
    run(qt / "bin/windeployqt.exe", "--qmldir", ROOT / "client/ui", "--release",
        "--include-plugins", "qoffscreen", "--no-translations", "--compiler-runtime", exe)
    if signed or rehearsal:
        sign_windows(library, rehearsal)
        sign_windows(exe, rehearsal)
    compiler = shutil.which("ISCC.exe") or "ISCC.exe"
    windows_messages(work)
    run(compiler, "/Qp", f"/DStage={work}", f"/DOutput={output}", f"/DVersion={version}",
        HERE / "windows.iss")
    installer = output / f"GrigDesk-{version}-windows-x64-Setup.exe"
    if signed or rehearsal:
        sign_windows(installer, rehearsal)
    if rehearsal:
        shutil.copyfile(Path(os.environ["RUNNER_TEMP"]) / "rehearsal.pem", output / "rehearsal.pem")
    for mode in MODES:
        folder = work / ("install " + mode)
        windows_setup(installer, folder, f"/TYPE={mode}")
        verify(folder, mode, work / mode / "data")
    verify_windows_maintenance(installer, work)
    return installer


def write_plist(file, values):
    """Сохраняем системные поля из шаблона Qt и добавляем собственные.
    В установщике отдельное имя пакета и свой исполняемый файл.
    """
    initial = plistlib.loads(file.read_bytes()) if file.exists() else {}
    file.write_bytes(plistlib.dumps({**initial, **values}))


def prepare_mac_client(work, qt, build, identity):
    """Копируем зависимости до подписи клиента, включая платформу offscreen.
    Запуск установленной копии не должен зависеть от наличия SDK в PATH.
    """
    bundle = build / "GrigDesk.app"
    contents = bundle / "Contents"
    plugins = contents / "PlugIns/platforms"
    plugins.mkdir(parents=True, exist_ok=True)
    shutil.copy2(qt / "plugins/platforms/libqoffscreen.dylib", plugins)
    write_plist(contents / "Info.plist", {
        "NSMicrophoneUsageDescription": "GrigDesk uses the microphone for voice input.",
        "LSMinimumSystemVersion": "15.0",
    })
    flag = "-codesign=-" if identity == "-" else f"-sign-for-notarization={identity}"
    run(qt / "bin/macdeployqt", bundle, f"-qmldir={ROOT / 'client/ui'}", flag)
    run("codesign", "--verify", "--deep", "--strict", bundle)
    return bundle


def make_installer(work, bundle, version, identity):
    """Пакеты раскрываются в профиле пользователя без sudo.
    ditto сохраняет подписи приложения, ссылки Qt и права помощников сервера.
    """
    image = work / "image"
    contents = image / "Install GrigDesk.app/Contents"
    resources = contents / "Resources"
    resources.mkdir(parents=True)
    (resources / "installer.json").write_text(json.dumps(installer_texts()), encoding="utf-8")
    executable = contents / "MacOS/Install"
    executable.parent.mkdir()
    run("xcrun", "swiftc", "-O", "-parse-as-library", HERE / "maintenance.swift",
        HERE / "install.swift", "-o", executable)
    write_plist(contents / "Info.plist", {
        "CFBundleExecutable": "Install", "CFBundleIdentifier": "com.grigdesk.install",
        "CFBundlePackageType": "APPL", "CFBundleName": "Install GrigDesk",
        "CFBundleVersion": version, "CFBundleShortVersionString": version,
        "LSMinimumSystemVersion": "15.0",
    })
    run("ditto", "-c", "-k", "--keepParent", bundle, resources / "client.zip")
    server = work / "server-component"
    server.mkdir()
    (work / "backend").rename(server / "backend")
    launcher = server / "GrigDesk Server.command"
    launcher.write_text('#!/bin/sh\ncd "$(dirname "$0")/backend" || exit 1\n'
                        'exec ./runtime/node/bin/node ./server/desktop.cjs\n', encoding="utf-8")
    launcher.chmod(0o755)
    run("ditto", "-c", "-k", server, resources / "server.zip")
    shutil.copyfile(work / "LICENSE", resources / "LICENSE")
    sign_mac(contents.parent, identity)
    return image


def file_sha256(path):
    """Установщики занимают сотни мегабайт. Читаем одинаковыми порциями
    и исходный образ, и копию для подключения, и файл итогового отчёта.
    """
    digest = hashlib.sha256()
    with path.open("rb") as file:
        for block in iter(lambda: file.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def copy_image(installer, work, expected):
    """При занятости файла создаём независимую копию в каталоге проверки.
    Перед подключением сравниваем записанные на диск байты с подписанным DMG.
    """
    with tempfile.NamedTemporaryFile(dir=work, suffix=".dmg", delete=False) as dst:
        with installer.open("rb") as src:
            shutil.copyfileobj(src, dst, length=1024 * 1024)
        dst.flush()
        os.fsync(dst.fileno())
        copy = Path(dst.name)
    if file_sha256(copy) != expected:
        raise ValueError("Копия DMG отличается от установщика")
    return copy


def attach_image(installer, mount):
    """Повторяем только явный временный отказ до появления точки монтирования.
    Каждый раз требуем от hdiutil проверки образа и подключения только для чтения.
    """
    command = ["hdiutil", "attach", "-verify", "-readonly", "-nobrowse", "-mountpoint", mount]
    busy = "hdiutil: attach failed - Resource temporarily unavailable"
    expected = file_sha256(installer)
    image = installer
    for attempt, delay in enumerate((1, 2, 4, 8, 15, 30, 0)):
        result = subprocess.run([*command, image], env={**os.environ, "LC_ALL": "C"},
                                stderr=subprocess.PIPE, text=True, timeout=120)
        if result.stderr:
            print(result.stderr.rstrip(), file=sys.stderr)
        if result.returncode == 0:
            return expected
        if not delay or result.stderr.strip() != busy or mount.is_mount():
            result.check_returncode()
        if attempt in (0, 3):
            image = copy_image(installer, mount.parent, expected)
        print(f"Образ занят, повтор подключения через {delay} с.", file=sys.stderr)
        time.sleep(delay)


def mac_install_parent(work):
    """Foundation убирает /private у системных путей, а Path.resolve() его добавляет.
    Сокращаем путь только для установщика и только после сверки существующей папки.
    """
    if not (work.is_relative_to("/private/var") or work.is_relative_to("/private/tmp")):
        return work

    alias = Path("/") / work.relative_to("/private")
    if not alias.samefile(work):
        raise ValueError("Пути временной папки установки macOS указывают на разные каталоги")
    return alias


def mac(work, qt, build, output, version, identity, rehearsal):
    """Испытываем установщик именно с подключённого образа.
    Нотарификация подписанного DMG выполняется перед его проверкой.
    """
    check = work / "test-maintenance"
    run("xcrun", "swiftc", "-parse-as-library", HERE / "maintenance.swift",
        HERE / "test_maintenance.swift", "-o", check)
    run(check, timeout=60)
    bundle = prepare_mac_client(work, qt, build, identity)
    image = make_installer(work, bundle, version, identity)
    arch = "arm64" if target() == "darwin-arm64" else "x64"
    installer = output / f"GrigDesk-{version}-macos-{arch}.dmg"
    run("hdiutil", "create", "-format", "UDZO", "-srcfolder", image, "-volname", "GrigDesk", installer)
    if identity != "-":
        run("codesign", "--sign", identity, "--timestamp", installer)
        run("xcrun", "notarytool", "submit", installer, "--keychain-profile", "grigdesk", "--wait")
        run("xcrun", "stapler", "staple", installer)
        run("xcrun", "stapler", "validate", installer)
    elif rehearsal:
        sign_mac(installer, "-")
        run("codesign", "--verify", "--strict", installer)
    mount = work / "mount"
    attached = False
    try:
        checked = attach_image(installer, mount)
        attached = True
        program = mount / "Install GrigDesk.app/Contents/MacOS/Install"
        parent = mac_install_parent(work)
        for mode in MODES:
            folder = work / ("install " + mode)
            run(program, "--verify-install", mode, parent / folder.name, timeout=180)
            verify(folder, mode, work / mode / "data")
    finally:
        if attached or mount.is_mount():
            run("hdiutil", "detach", mount)
    if file_sha256(installer) != checked:
        raise ValueError("Установщик DMG изменился за время проверки")
    return installer


def main():
    """Имя файла и отчёт вычисляются по фактической платформе.
    При ошибке проверки Actions не выдаёт установщик в качестве артефакта.
    """
    parser = argparse.ArgumentParser()
    parser.add_argument("--qt", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    signing = parser.add_mutually_exclusive_group()
    signing.add_argument("--signed", action="store_true")
    signing.add_argument("--rehearsal", action="store_true")
    args = parser.parse_args()
    if sys.platform not in ("win32", "darwin"):
        parser.error("Нужна машина Windows или macOS")
    version = os.environ.get("GRIGDESK_RELEASE_VERSION", (ROOT / "VERSION").read_text().strip())
    identity = os.environ["GRIGDESK_MAC_IDENTITY"] if sys.platform == "darwin" and args.signed else "-"
    if sys.platform == "darwin" and args.signed and not identity.startswith("Developer ID Application:"):
        parser.error("Нужен Developer ID Application")
    output = args.output.resolve()
    output.mkdir()
    qt = args.qt.resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix="gd-") as directory:
        work = Path(directory).resolve()
        shutil.copyfile(ROOT / "LICENSE", work / "LICENSE")
        stage(work, work / "archives", identity)
        build = build_qt(work, qt)
        if sys.platform == "win32":
            file = windows(work, qt, build, output, version, args.signed, args.rehearsal)
        else:
            file = mac(work, qt, build, output, version, identity, args.rehearsal)
        commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
        report = {"version": version, "platform": target(), "commit": commit, "modes": MODES,
                  "signed": args.signed, "rehearsal": args.rehearsal,
                  "file": file.name, "bytes": file.stat().st_size,
                  "sha256": file_sha256(file)}
        (output / (file.name + ".json")).write_text(json.dumps(report, indent=2) + "\n")


if __name__ == "__main__":
    main()
