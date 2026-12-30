"""CLI диктовки для сервера Windows. Веса выбирает пользователь в настройках."""

import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import zipfile


RELEASE = "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip"
LICENSE = ("https://raw.githubusercontent.com/ggml-org/whisper.cpp/"
           "5eaee0cc9024eb9e9a99469199920c8b7f5cb9ec/LICENSE")
CPUS = ("x64", "sse42", "sandybridge", "haswell", "cannonlake", "cascadelake",
        "icelake", "skylakex", "alderlake")
FILES = ("whisper-cli.exe", "whisper.dll", "ggml.dll", "ggml-base.dll",
         *(f"ggml-cpu-{cpu}.dll" for cpu in CPUS))


def verified(cache, url, digest):
    """Файлы кэша разделены по контрольным суммам.
    Проверяем также уже загруженный архив до чтения его содержимого.
    """
    cache.mkdir(parents=True, exist_ok=True)
    file = cache / digest
    if not file.exists():
        temp = cache / (digest + ".part")
        subprocess.run(["curl", "--fail", "--location", "--proto", "=https", "--retry", "3",
                        "--max-time", "300", "--output", temp, url], check=True)
        if hashlib.sha256(temp.read_bytes()).hexdigest() != digest:
            raise ValueError("Контрольная сумма загрузки whisper.cpp не совпадает")
        temp.replace(file)
    if hashlib.sha256(file.read_bytes()).hexdigest() != digest:
        raise ValueError("Контрольная сумма кэша whisper.cpp не совпадает")
    return file


def redist(directory):
    """Берём распространяемые DLL одной версии из установленной Visual Studio.
    Чистая установка Server не содержит библиотек Qt или системного Python.
    """
    vswhere = Path(os.environ["ProgramFiles(x86)"]) / "Microsoft Visual Studio/Installer/vswhere.exe"
    vs = subprocess.check_output([vswhere, "-latest", "-products", "*", "-utf8", "-requires",
                                  "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
                                  "-property", "installationPath"], encoding="utf-8").strip()
    if not vs:
        raise ValueError("Не найдены инструменты Visual C++")
    dlls = {"CRT": ("msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll"),
            "OpenMP": ("vcomp140.dll",)}
    versions = (Path(vs) / "VC/Redist/MSVC").glob("14.*/x64")
    for x64 in sorted(versions, reverse=True):
        files = [next(x64.glob(f"Microsoft.VC*.{group}/{name}"), None)
                 for group, names in dlls.items() for name in names]
        if all(files):
            for file in files:
                shutil.copyfile(file, directory / file.name)
            return
    raise ValueError("Нет библиотек Visual C++ и OpenMP для Windows x64")


def stage_whisper(directory, cache):
    """Копируем только движок CPU, обязательные библиотеки и лицензию.
    Загруженный архив не задаёт имена целевых файлов и не устанавливает другие утилиты.
    """
    archive = verified(cache, RELEASE, "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b")
    license_file = verified(cache, LICENSE, "94f29bbed6a22c35b992c5c6ebf0e7c92f13b836b90f36f461c9cf2f0f1d010d")
    directory.mkdir()
    with zipfile.ZipFile(archive) as package:
        for name in FILES:
            (directory / name).write_bytes(package.read("Release/" + name))
    shutil.copyfile(license_file, directory / "LICENSE")
    redist(directory)
    subprocess.run([directory / "whisper-cli.exe", "--help"], cwd=directory, check=True,
                   timeout=30, capture_output=True)
