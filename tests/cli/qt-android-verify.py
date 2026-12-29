"""Проверки общего выпуска Android без SDK, устройства и ключей подписи."""

from io import BytesIO
from pathlib import Path
import struct
import sys
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tools/qtAndroid"))

from release import apk_certificate
from verify import verify_archive, verify_library


def library(machine, alignment=16384):
    """Минимальный заголовок ELF64 с одним загружаемым сегментом.
    Машину задаём независимо от ABI, которую заявляет каталог архива.
    """
    header = bytearray(64)
    header[:6] = b"\x7fELF\x02\x01"
    struct.pack_into("<H", header, 18, machine)
    struct.pack_into("<Q", header, 32, len(header))
    struct.pack_into("<HH", header, 54, 56, 1)
    return BytesIO(header + struct.pack("<II6Q", 1, 0, 0, 0, 0, 0, 0, alignment))


class AndroidVerification(unittest.TestCase):
    def test_native_architecture(self):
        for abi, machine, wrong in [("arm64-v8a", 183, 62), ("x86_64", 62, 183)]:
            with self.subTest(abi=abi):
                verify_library(library(machine), "qt.so", abi)
                with self.assertRaisesRegex(ValueError, "Не " + abi):
                    verify_library(library(wrong), "qt.so", abi)
                with self.assertRaisesRegex(ValueError, "16 КБ"):
                    verify_library(library(machine, 4096), "qt.so", abi)

    def test_manifest_belongs_to_one_plan(self):
        with tempfile.TemporaryDirectory() as work:
            apk = Path(work) / "grigdesk.apk"
            manifest = Path(work) / "plan.json"
            manifest.write_bytes(b'{"runId":"20"}\n')
            with ZipFile(apk, "w") as archive:
                archive.writestr("assets/grigdesk/release.json", b'{"runId":"21"}\n')
            with self.assertRaisesRegex(ValueError, "не соответствует плану"):
                verify_archive(apk, "github", "arm64-v8a", manifest)
            with self.assertRaisesRegex(ValueError, "Лишняя опись"):
                verify_archive(apk, "github", "arm64-v8a", None)
            with ZipFile(apk, "w") as archive:
                archive.writestr("assets/other.json", manifest.read_bytes())
            with self.assertRaisesRegex(ValueError, "не соответствует плану"):
                verify_archive(apk, "github", "arm64-v8a", manifest)

    @patch("release.run")
    def test_one_release_signer(self, run):
        pin = "de" * 32
        digest = f"Signer #1 certificate SHA-256 digest: {pin}\n"
        run.return_value = ("Number of signers: 1\n" + digest).encode()
        self.assertEqual(apk_certificate("test.apk"), pin)
        run.assert_called_once_with("apksigner", "verify", "--verbose", "--print-certs", "test.apk")
        for count in (2, 10):
            run.return_value = (f"Number of signers: {count}\n" + digest).encode()
            with self.assertRaisesRegex(ValueError, "подпись"):
                apk_certificate("test.apk")
        debug = "Number of signers: 1\nSigner #1 certificate DN: CN=Android Debug\n"
        run.return_value = (debug + digest).encode()
        with self.assertRaisesRegex(ValueError, "подпись"):
            apk_certificate("test.apk")


if __name__ == "__main__":
    unittest.main()
