"""Фиксированные версии SDK для временной машины GitHub Actions."""

import hashlib
import os
from pathlib import Path
import subprocess
import sys

from backend import target


def select_mac_drivers(prefix):
    """В одноразовом SDK оставляем SQLite и исключаем три ненужных клиенту драйвера.
    Иначе macdeployqt копирует ссылки на локальные Mimer, iODBC и Postgres.app.
    """
    drivers = prefix / "plugins/sqldrivers"
    if not drivers.resolve().is_relative_to(prefix.resolve()):
        raise ValueError("Драйверы Qt вне временной установки")
    for name in ("libqsqlmimer.dylib", "libqsqlodbc.dylib", "libqsqlpsql.dylib"):
        (drivers / name).unlink(missing_ok=True)


def provide_sdk():
    """В Linux этот сценарий не вызывается. На каждой машине ставим
    единственную архитектуру и добавляем её инструментальные пути в Actions.
    """
    if target() != os.environ["DESKTOP_TARGET"]:
        raise ValueError("Архитектура машины не совпала с заданием")
    windows = sys.platform == "win32"
    base = Path(os.environ["RUNNER_TEMP"]) / "sdk"
    base.mkdir()
    venv = base / "venv"
    subprocess.run([sys.executable, "-m", "venv", venv], check=True)
    python = venv / ("Scripts/python.exe" if windows else "bin/python3")
    subprocess.run([python, "-m", "pip", "install", "aqtinstall==3.3.0", "ninja==1.13.0"], check=True)
    host, arch = ("windows", "win64_mingw") if windows else ("mac", "clang_64")
    aqt = [python, "-m", "aqt"]
    subprocess.run([*aqt, "install-qt", host, "desktop", "6.10.2", arch, "-O", base,
                    "--modules", "qtmultimedia"], cwd=base, check=True)
    prefix, = [file for file in (base / "6.10.2").iterdir() if (file / "bin").is_dir()]
    paths = [python.parent]
    if windows:
        subprocess.run([*aqt, "install-tool", host, "desktop", "tools_mingw1310",
                        "qt.tools.win64_mingw1310", "-O", base], cwd=base, check=True)
        paths.append((base / "Tools/mingw1310_64/bin").resolve(strict=True))
        inno = base / "is.exe"
        subprocess.run(["curl.exe", "--fail", "--location", "--retry", "3", "-o", inno,
                        "https://github.com/jrsoftware/issrc/releases/download/is-6_7_4/innosetup-6.7.4.exe"],
                       check=True)
        digest = "a549929319f9120716677c685535ca4671e4b937b5fdc87e2585f32d8eb30e8c"
        if hashlib.sha256(inno.read_bytes()).hexdigest() != digest:
            raise ValueError("Контрольная сумма Inno Setup не совпадает")
        subprocess.run([inno, "/CURRENTUSER", "/VERYSILENT", "/NORESTART", "/SP-",
                        f"/DIR={base / 'inno'}"], check=True)
        paths.append(base / "inno")
    else:
        select_mac_drivers(prefix)
    with open(os.environ["GITHUB_PATH"], "a", encoding="utf-8") as file:
        for directory in paths:
            print(directory, file=file)
    with open(os.environ["GITHUB_ENV"], "a", encoding="utf-8") as file:
        print(f"GRIGDESK_QT_PREFIX={prefix}", file=file)


if __name__ == "__main__":
    provide_sdk()
