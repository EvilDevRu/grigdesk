"""Проверки поставки, которым не нужна конкретная настольная ОС."""

from hashlib import sha256
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from backend import runtime, runtime_pin
from package import MAINTENANCE, MODES, installer_texts, windows_messages
from verify import check_manifest, verify


class DesktopPackageTest(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.backend = self.root / "backend"
        self.backend.mkdir()

    def test_installer_actions(self):
        """На обеих платформах и в обоих языках доступны все пять действий.
        Сверяем локализованные строки после преобразования для Inno Setup.
        """
        translations = installer_texts()
        windows_messages(self.root)
        lines = (self.root / "messages.isl").read_text(encoding="utf-8-sig").splitlines()
        self.assertEqual(MAINTENANCE, ("update", "repair", "change", "uninstall", "purge"))
        for language in ("ru", "en"):
            table = translations[language]
            for key in (*MAINTENANCE, *MODES, "purgeConfirm"):
                self.assertIn(f"{language}.gd_{key}={table[key]}", lines)
            self.assertIn("DELETE", table["purgeConfirm"])

    def test_runtime_requires_expected_archive(self):
        """Для всех трёх платформ используем общий номер и разные суммы.
        Повреждённый архив в кэше отвергается до записи целевой программы.
        """
        hashes = set()
        for name in ("windows-x64", "darwin-arm64", "darwin-x64"):
            archive, digest = runtime_pin(name)
            self.assertRegex(digest, r"^[a-f0-9]{64}$")
            hashes.add(digest)
            (self.root / archive).write_bytes(b"corrupt")
            with self.assertRaises(ValueError):
                runtime(self.backend / "node", self.root, name)
            self.assertFalse((self.backend / "node").exists())
        self.assertEqual(len(hashes), 3)

    def test_server_inventory(self):
        """Сверяем содержимое, а не только размер и наличие файла.
        Лишняя программа или ссылка тоже должны останавливать приёмку.
        """
        entry = self.backend / "desktop.cjs"
        entry.write_bytes(b"ok")
        file = {"path": entry.name, "size": 2, "type": "file", "sha256": sha256(b"ok").hexdigest()}
        (self.backend / "release.json").write_text(json.dumps({"files": [file]}))
        check_manifest(self.backend)
        entry.write_bytes(b"no")
        with self.assertRaises(ValueError):
            check_manifest(self.backend)
        entry.write_bytes(b"ok")
        (self.backend / "unexpected").touch()
        with self.assertRaises(ValueError):
            check_manifest(self.backend)

    def test_wrong_components(self):
        """Неполная пара и сервер в режиме Remote считаются ошибкой.
        Для дефектного пакета даже временный профиль не должен появляться.
        """
        for mode in ("remote", "local"):
            with self.assertRaises(ValueError):
                verify(self.root, mode, self.root / "home")
            self.assertFalse((self.root / "home").exists())


if __name__ == "__main__":
    unittest.main()
