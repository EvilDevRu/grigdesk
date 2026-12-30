"""Сборка серверного комплекта без зависимости от Node на целевой машине."""

import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import tarfile
import zipfile

from windows_whisper import stage_whisper


ROOT = Path(__file__).resolve().parents[2]
BUILD = ROOT / "server/build"


def target():
    """Цель совпадает с машиной, на которой будут проверены исполняемые файлы.
    Не допускаем подмены ОС через переменные окружения кросс-компилятора.
    """
    cpu = platform.machine().lower()
    arch = {"amd64": "x64", "x86_64": "x64", "arm64": "arm64"}.get(cpu)
    name = f"{platform.system().lower()}-{arch}"
    if name not in ("darwin-arm64", "darwin-x64", "windows-x64", "linux-x64"):
        raise ValueError(f"Недоступная платформа: {name}")
    return name


def runtime_pin(name):
    """Используем существующие контрольные суммы выпуска.
    Для Windows поставщик публикует ZIP, для остальных платформ tar.xz.
    """
    base = json.loads((BUILD / "node-runtime.json").read_text())
    version = base["version"]
    if name == "windows-x64":
        return f"node-v{version}-win-x64.zip", base["windowsX64ZipSha256"]
    pin = base if name == "linux-x64" else json.loads((BUILD / f"node-runtime-{name}.json").read_text())
    if pin["version"] != version or pin["platform"] != name:
        raise ValueError("Разные версии Node в сборке")
    return f"node-v{version}-{name}.tar.xz", pin["sha256"]


def runtime(directory, cache, name):
    """Копируем закреплённый Node и его лицензию. Настольные Windows и macOS также получают штатный npm.
    При повреждении кэша распаковка не начинается.
    """
    filename, digest = runtime_pin(name)
    cache.mkdir(parents=True, exist_ok=True)
    file = cache / filename
    version = filename.split("-")[1]
    if not file.exists():
        subprocess.run(["curl", "--fail", "--retry", "3", "--max-time", "300", "--output", file,
                        f"https://nodejs.org/dist/{version}/{filename}"], check=True)
    if hashlib.sha256(file.read_bytes()).hexdigest() != digest:
        raise ValueError("Контрольная сумма Node не совпадает")

    (directory / "bin").mkdir(parents=True)
    if name == "windows-x64":
        with zipfile.ZipFile(file) as package:
            (directory / "bin/node.exe").write_bytes(package.read(file.stem + "/node.exe"))
            (directory / "LICENSE").write_bytes(package.read(file.stem + "/LICENSE"))
            npm = file.stem + "/node_modules/npm/"
            for entry in package.infolist():
                if entry.filename.startswith(npm) and not entry.is_dir():
                    relative = Path(entry.filename.removeprefix(npm))
                    if relative.is_absolute() or ".." in relative.parts or relative.drive:
                        raise ValueError("Недопустимый путь в архиве npm")
                    if any(part.startswith(".") for part in relative.parts):
                        continue
                    output = directory / "node_modules/npm" / relative
                    output.parent.mkdir(parents=True, exist_ok=True)
                    with package.open(entry) as source, output.open("wb") as stream:
                        shutil.copyfileobj(source, stream)
    else:
        with tarfile.open(file) as package:
            for relative in ("bin/node", "LICENSE"):
                entry = package.extractfile(filename.removesuffix(".tar.xz") + "/" + relative)
                with entry, (directory / relative).open("wb") as stream:
                    shutil.copyfileobj(entry, stream)
            if name.startswith("darwin-"):
                base = filename.removesuffix(".tar.xz") + "/"
                for member in package:
                    if member.isfile() and member.name.startswith(base + "lib/node_modules/npm/"):
                        relative = Path(member.name.removeprefix(base))
                        if relative.is_absolute() or ".." in relative.parts:
                            raise ValueError("Недопустимый путь в архиве npm")
                        if any(part.startswith(".") for part in relative.parts):
                            continue
                        output = directory / relative
                        output.parent.mkdir(parents=True, exist_ok=True)
                        with package.extractfile(member) as source, output.open("wb") as stream:
                            shutil.copyfileobj(source, stream)
        (directory / "bin/node").chmod(0o755)


def sign_mac(file, identity, entitlements=None):
    """При пробной сборке используем локальную подпись Mach-O.
    Для выдачи пользователям добавляем отметку времени и Hardened Runtime.
    """
    command = ["codesign", "--force", "--sign", identity]
    if identity != "-":
        command.extend(["--timestamp", "--options", "runtime"])
        if entitlements:
            command.extend(["--entitlements", entitlements])
    subprocess.run([*command, file], check=True)


def darwin_tools(work, backend, identity):
    """Встраиваем проверенный помощник в фабрику и передаём его серверу.
    Хеши относятся к уже подписанным файлам.
    """
    tools = backend / "server/runtime/darwin-tools"
    tools.mkdir(mode=0o700, parents=True)
    for name in ("process-identity", "setsid"):
        binary = tools / name
        subprocess.run(["xcrun", "clang", "-O2", "-mmacosx-version-min=15.0", "-o", binary,
                        ROOT / f"tools/macos/{name}.c"], check=True)
        sign_mac(binary, identity)
        binary.chmod(0o500)
        sha = tools / (name + ".sha256")
        sha.write_text(hashlib.sha256(binary.read_bytes()).hexdigest())
        sha.chmod(0o444)
    asset = ROOT / "utilities/internal/processidentity/darwin-process-identity.asset"
    overlay = work / "overlay.json"
    overlay.write_text(json.dumps({"Replace": {str(asset): str(tools / "process-identity")}}))
    return ["-overlay", str(overlay)]


def production_dependencies(work, server):
    """Скопировать только рабочие зависимости, не включая служебные файлы npm.
    Inno Setup пропускает скрытые файлы, поэтому отбираем их до расчёта хешей.
    """
    source = work / "dependencies"
    source.mkdir()
    for filename in ("package.json", "package-lock.json"):
        shutil.copyfile(ROOT / "server" / filename, source / filename)
        shutil.copyfile(source / filename, server / filename)
    subprocess.run([shutil.which("npm"), "ci", "--omit=dev", "--no-bin-links", "--ignore-scripts",
                    "--no-audit", "--no-fund"], cwd=source, check=True)
    shutil.copytree(source / "node_modules", server / "node_modules", symlinks=True,
                    ignore=shutil.ignore_patterns(".*"))


def stage(work, cache, identity="-"):
    """Создаём только новую папку. Все процессы запускаются от имени пользователя.
    Linux применяет этот путь только для теста комплекта до нативной приёмки.
    """
    name = target()
    backend = work / "backend"
    server = backend / "server"
    backend.mkdir()
    server.mkdir()
    runtime(backend / "runtime/node", cache, name)
    if name == "windows-x64":
        stage_whisper(backend / "runtime/whisper", cache / "whisper.cpp-b5907")
    production_dependencies(work, server)
    mac = name.startswith("darwin-")
    overlay = darwin_tools(work, backend, identity) if mac else []
    factory = work / ("factory.exe" if name == "windows-x64" else "factory")
    subprocess.run(["go", "build", *overlay, "-trimpath", "-buildvcs=false", "-ldflags", "-s -w",
                    "-o", factory, "./utilities/factory/cmd/factory"], cwd=ROOT, check=True,
                   env={**os.environ, "CGO_ENABLED": "0", "GOWORK": "off", "GOTOOLCHAIN": "local"})
    if mac:
        sign_mac(factory, identity)
    subprocess.run(["node", "server/scripts/buildDesktop.mts", work], cwd=ROOT, check=True,
                   env={**os.environ, "GRIGDESK_DESKTOP_SIGN": identity})
    return backend
