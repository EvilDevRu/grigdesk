"""Проверка содержимого и запуска после настоящей установки в пустой профиль."""

import hashlib
import http.client
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import time


def environment(home):
    """Каждый режим запускается с собственной папкой и свободным портом.
    Ошибка захвата порта никогда не разрешает остановить посторонний процесс.
    """
    home.mkdir(mode=0o700, parents=True)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    keep = {"systemroot", "windir", "comspec", "pathext", "temp", "tmp", "tmpdir", "lang"}
    env = {k: v for k, v in os.environ.items() if k.lower() in keep}
    env.update(HOME=str(home.parent), USERPROFILE=str(home.parent), PATH=os.defpath)
    if sys.platform == "win32":
        root = Path(os.environ["SystemRoot"])
        env.update(PATH=os.pathsep.join([str(root / "System32"), str(root)]),
                   APPDATA=str(home.parent / "Roaming"), LOCALAPPDATA=str(home.parent / "Local"))
    if sys.platform.startswith("linux"):
        env["GRIGDESK_WINDOW_KEY_PATH"] = str(home / f"state/window-auth/window-key-{port}")
    return {**env, "GRIGDESK_HOME": str(home), "GRIGDESK_PORT": str(port),
            "QT_QUICK_BACKEND": "software"}


def check_manifest(backend):
    """Проверяем байты всех файлов после распаковки, включая Go-фабрику.
    Пропущенный или изменённый установщиком компонент блокирует выдачу пакета.
    """
    manifest = json.loads((backend / "release.json").read_text(encoding="utf-8"))
    seen = set()
    for entry in manifest["files"]:
        file = backend / entry["path"]
        if file.is_symlink() or entry["type"] != "file" or not file.resolve().is_relative_to(backend):
            raise ValueError(f"Недопустимый путь {file}")
        digest = hashlib.sha256(file.read_bytes()).hexdigest()
        if entry["size"] != file.stat().st_size or entry["sha256"] != digest:
            raise ValueError(f"Повреждён файл {file}")
        seen.add(file)
    actual = {file for file in backend.rglob("*") if file.is_file()}
    if not seen or actual != seen | {backend / "release.json"}:
        raise ValueError("Состав сервера изменился при установке")


def probe_server(backend, env):
    """Проверяем запуск сервера отдельно от Qt тем же вложенным Node.
    Подаём EOF через личный канал только своему дочернему процессу.
    """
    node = "node.exe" if sys.platform == "win32" else "node"
    command = [backend / "runtime/node/bin" / node, backend / "server/desktop.cjs", "--desktop-child"]
    with subprocess.Popen(command, cwd=backend, env=env, stdin=subprocess.PIPE) as child:
        try:
            deadline = time.monotonic() + 70
            while time.monotonic() < deadline:
                if child.poll() is not None:
                    raise RuntimeError(f"Сервер завершился с кодом {child.returncode}")
                conn = http.client.HTTPConnection("127.0.0.1", int(env["GRIGDESK_PORT"]), timeout=2)
                try:
                    conn.request("GET", "/api/auth/state")
                    response = conn.getresponse()
                    auth = json.loads(response.read())
                    if response.status == 200 and auth["method"] == "window-key" and auth["configured"]:
                        break
                except (ConnectionRefusedError, TimeoutError):
                    pass
                finally:
                    conn.close()
                time.sleep(0.25)
            else:
                raise TimeoutError("Не дождались готовности сервера")
            child.stdin.close()
            code = child.wait(timeout=45)
            if code != 0:
                raise RuntimeError(f"После закрытия канала сервер завершился с кодом {code}")
        finally:
            if child.poll() is None:
                child.kill()


def verify(root, mode, home):
    """Только local запускает пару, remote содержит окно, server содержит сервер.
    Для local проверяем полный обмен ключа на сессию из настоящего клиента.
    """
    windows = sys.platform == "win32"
    client = root / ("client/GrigDesk.exe" if windows else "GrigDesk.app/Contents/MacOS/GrigDesk")
    backend = root / "backend"
    if client.is_file() != (mode != "server") or backend.is_dir() != (mode != "remote"):
        raise ValueError(f"Неверная комплектация режима {mode}")
    env = environment(home)
    if backend.exists():
        check_manifest(backend)
    if mode == "server":
        probe_server(backend, env)
        return
    probe = "--grigdesk-local-probe" if mode == "local" else "--grigdesk-release-probe"
    subprocess.run([client, probe], cwd=home, env=env, timeout=110, check=True)
