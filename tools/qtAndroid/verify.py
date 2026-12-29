"""Проверка фактического APK/AAB GrigDesk Qt средствами SDK 36 и JDK 21."""

import hashlib
import os
from pathlib import Path
import re
import struct
import subprocess
from xml.etree import ElementTree
from zipfile import ZipFile


PACKAGE = "com.grigdesk.app"
ELF_MACHINES = {"arm64-v8a": 183, "x86_64": 62}
RELEASE_ASSET = "assets/grigdesk/release.json"
SCANNER = "local.grigdesk.qtpreview.PairScanner"
ANDROID = "{http://schemas.android.com/apk/res/android}"
PERMISSIONS = {
    "android.permission.INTERNET",
    "android.permission.CAMERA",
    "android.permission.RECORD_AUDIO",
    "android.permission.POST_NOTIFICATIONS",
    f"{PACKAGE}.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION",
}
BUNDLETOOL_HASH = "378b5434cd1378bef6b2bc527b8c7f0ff2584b273830335bce54d6d0813c8584"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha256(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def run(*args, env=None):
    """Инструменты SDK берём из указанного каталога, не из текущей папки.
    Пароли передаются только процессам подписи через окружение.
    """
    tool, *params = args
    if tool in ("aapt2", "zipalign", "apksigner"):
        sdk = os.getenv("ANDROID_SDK_ROOT") or os.getenv("ANDROID_HOME")
        require(sdk, "Укажите ANDROID_HOME с Build Tools 36.0.0")
        tool = Path(sdk) / "build-tools/36.0.0" / tool
    elif os.getenv("JAVA_HOME"):
        tool = Path(os.environ["JAVA_HOME"]) / "bin" / tool
    return subprocess.check_output([tool, *params], env=env, timeout=180)


def verify_library(stream, name, abi):
    """Проверяем все сегменты LOAD именно из архива, в том числе плагины Qt.
    Выравнивание внутри ELF не следует из выравнивания самого ZIP.
    """
    header = stream.read(64)
    require(len(header) == 64, f"Неполный заголовок ELF: {name}")
    machine = struct.unpack_from("<H", header, 18)[0]
    require(header[:6] == b"\x7fELF\x02\x01" and machine == ELF_MACHINES[abi], f"Не {abi}: {name}")
    offset = struct.unpack_from("<Q", header, 32)[0]
    size, count = struct.unpack_from("<HH", header, 54)
    require(64 <= offset <= 65536 and size == 56 and 0 < count <= 1024, f"Неверный ELF: {name}")
    stream.seek(offset)
    loads = 0
    for _ in range(count):
        segment = stream.read(size)
        require(len(segment) == size, f"Неполная таблица сегментов ELF: {name}")
        kind, _, pos, address, _, _, _, alignment = struct.unpack("<II6Q", segment)
        if kind == 1:
            loads += 1
            require(alignment >= 16384 and (address - pos) % 16384 == 0, f"Нет поддержки 16 КБ: {name}")
    require(loads, f"Нет сегментов LOAD: {name}")


def verify_archive(file, channel, abi, release_manifest):
    """Отсекаем другие Android-клиенты даже при верном имени APK.
    У клиента обязательны ядро Go, исполняемая библиотека Qt и мультимедиа.
    """
    base = "base/" if channel == "play" else ""
    prefix = base + f"lib/{abi}/"
    with ZipFile(file) as archive:
        names = archive.namelist()
        require(len(names) == len(set(names)), "Повторяющиеся записи в пакете")
        if release_manifest:
            expected = release_manifest.read_bytes()
            require(channel == "github" and RELEASE_ASSET in names
                    and archive.getinfo(RELEASE_ASSET).file_size == len(expected)
                    and archive.read(RELEASE_ASSET) == expected, "APK не соответствует плану выпуска")
        else:
            require(base + RELEASE_ASSET not in names, "Лишняя опись общего выпуска")
        notices = base + "assets/grigdesk/licenses/"
        licenses = ("GrigDesk", "Go", "libvterm", "LGPL-3", "GPL-3", "LGPL-2.1", "Apache-2.0")
        files = [f"{name}.txt" for name in licenses] + ["Android-NOTICE", "Android-NOTICE.toolchain"]
        for name in files:
            path = notices + name
            require(path in names and archive.getinfo(path).file_size > 500, f"Нет текста лицензии {name}")
        for library in ("libgrigdesk_core", f"libgrigdesk-qt_{abi}", f"libQt6Multimedia_{abi}"):
            require(prefix + library + ".so" in names, f"Нет {library}")
        main = archive.read(prefix + f"libgrigdesk-qt_{abi}.so")
        # QStringLiteral хранится в UTF-16. Проверяем поставку вместе с её
        # ресурсами, чтобы при повторной сборке отличить перепутанные каталоги.
        link = "github.com/EvilDevRu/grigdesk/releases?q=qt-android-v".encode("utf-16le")
        require((link in main) == (channel == "github"), "Неверная ссылка на внешние выпуски")
        require(b"grigdesk.com/ru/privacy/" in main, "Нет ссылки на политику")
        libraries = [item for item in names if item.endswith(".so")]
        for item in libraries:
            require(item.startswith(prefix), f"Неожиданный ABI: {item}")
            with archive.open(item) as stream:
                verify_library(stream, item, abi)
        return len(libraries)


def match(pattern, data):
    result = re.search(pattern, data, re.MULTILINE)
    require(result, f"В пакете не найдено {pattern}")
    return result.group(1)


def inspect_apk(file, channel, abi):
    """Доверяем объединённому манифесту APK, включая добавленные Gradle разрешения.
    Проверяем также класс сканера, имя которого не зависит от applicationId.
    """
    run("zipalign", "-c", "-P", "16", "4", file)
    info = run("aapt2", "dump", "badging", file).decode()
    tree = run("aapt2", "dump", "xmltree", file, "--file", "AndroidManifest.xml").decode()
    require(match(r"^package: name='([^']+)'", info) == PACKAGE, "Неверный пакет")
    require("minSdkVersion:'30'" in info and "targetSdkVersion:'36'" in info, "Неверный SDK")
    require("application-debuggable" not in info and "application-testOnly" not in info, "Отладочный APK")
    require("application-label:'GrigDesk'" in info and SCANNER in tree, "Неверное имя или сканер")
    require(re.findall(r"^native-code: (.+)$", info, re.MULTILINE) == [f"'{abi}'"], "Неверный ABI")
    marker = r'android:name[^\n]*="com\.grigdesk\.distribution"[^\n]*\n\s*A: [^\n]*:value[^=]*="([^"]+)"'
    require(match(marker, tree) == channel, "Пакет другого канала")
    permissions = set(re.findall(r"^uses-permission[^:]*: name='([^']+)'", info, re.MULTILINE))
    require(permissions == PERMISSIONS, f"Изменились разрешения: {permissions ^ PERMISSIONS}")
    return match(r"versionName='([^']+)'", info), int(match(r"versionCode='(\d+)'", info))


def inspect_bundle(file):
    """Bundletool разбирает protobuf-манифест, проверяет модули и упаковку.
    Запускаем только проверенный выпуск утилиты, также в задании подписи.
    """
    jar = Path(os.environ["BUNDLETOOL_JAR"])
    require(sha256(jar) == BUNDLETOOL_HASH, "Проверьте SHA-256 bundletool 1.18.2")
    java = ("java", "-jar", jar)
    target = f"--bundle={file}"
    run(*java, "validate", target)
    config = run(*java, "dump", "config", target)
    require(b"PAGE_ALIGNMENT_16K" in config, "Не настроено выравнивание AAB для 16 КБ")
    manifest = ElementTree.fromstring(run(*java, "dump", "manifest", target))
    require(manifest.get("package") == PACKAGE, "Неверный пакет AAB")
    sdk = manifest.find("uses-sdk")
    require(sdk is not None and sdk.get(ANDROID + "minSdkVersion") == "30", "Неверный min SDK")
    require(sdk.get(ANDROID + "targetSdkVersion") == "36", "Неверный target SDK")
    app = manifest.find("application")
    require(app is not None and app.get(ANDROID + "debuggable", "false") == "false", "Отладочный AAB")
    metadata = {p.get(ANDROID + "name"): p.get(ANDROID + "value") for p in app.findall("meta-data")}
    require(metadata.get("com.grigdesk.distribution") == "store", "Неверный канал AAB")
    require(SCANNER in [p.get(ANDROID + "name") for p in app.findall("activity")], "Нет сканера в AAB")
    permissions = {p.get(ANDROID + "name") for p in manifest.findall("uses-permission")}
    require(permissions == PERMISSIONS, "Изменились разрешения AAB")
    return manifest.attrib[ANDROID + "versionName"], int(manifest.attrib[ANDROID + "versionCode"])


def inspect(file, channel, expected, abi="arm64-v8a", release_manifest=None):
    """Сверка связывает публичную версию с кодом установленного приложения.
    Опечатка в версии ручного запуска не должна уходить в магазин.
    """
    bundle = channel == "play"
    require(file.suffix == (".aab" if bundle else ".apk"), "Формат файла не соответствует каналу")
    require(abi in ELF_MACHINES and (abi == "arm64-v8a" or channel == "github"), "Недопустимый ABI")
    count = verify_archive(file, channel, abi, release_manifest)
    if bundle:
        version, code = inspect_bundle(file)
    else:
        version, code = inspect_apk(file, "github" if channel == "github" else "store", abi)
    require(re.fullmatch(r"0\.3\.[1-9][0-9]*", version), "Неизвестная серия Qt")
    require(code == int(version.split(".")[-1]) + 4, "Неверный versionCode")
    require(not expected or expected == version, f"Ожидалась {expected}, в пакете {version}")
    return dict(package=PACKAGE, channel=channel, version=version, versionCode=code, libraries=count)
