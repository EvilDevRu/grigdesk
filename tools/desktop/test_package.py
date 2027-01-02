"""Проверки поставки, которым не нужна конкретная настольная ОС."""

from hashlib import sha256
from io import StringIO
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from backend import runtime, runtime_pin
from package import MAINTENANCE, MODES, attach_image, installer_texts, mac_install_parent
from package import windows_messages, windows_setup
from provision import provide_go_modules, select_mac_drivers
from verify import check_manifest, probe_server, verify
from windows_whisper import stage_whisper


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

    @patch("package.sys.stderr", new_callable=StringIO)
    @patch("package.subprocess.run")
    def test_windows_setup_busy(self, execute, stderr):
        """Отрицательная проверка требует отказа именно из-за занятого приложения.
        Обычный запуск обязан сохранить код ошибки, неизвестный текст в журнал CI не попадает.
        """
        installer = self.root / "Setup.exe"
        folder = self.root / "install server"
        messages = installer_texts()
        error = subprocess.CalledProcessError(7, ["Setup.exe"])
        message = messages["en"]["busy"]

        def reject(args, **kwargs):
            """Создаём журнал в переданной папке как настоящий установщик.
            Следующая команда не должна увидеть сообщение предыдущей.
            """
            log, = [Path(arg[5:]) for arg in args if str(arg).startswith("/LOG=")]
            self.assertFalse(log.exists())
            log.write_text(f"12:34:56   PrepareToInstall failed: {message}\n", encoding="utf-8-sig")
            raise error

        execute.side_effect = reject
        for language in ("ru", "en"):
            message = messages[language]["busy"]
            windows_setup(installer, folder, "/MANAGE=change", "/TYPE=remote", expect_busy=True)
            with self.assertRaises(subprocess.CalledProcessError) as failure:
                windows_setup(installer, folder, "/MANAGE=update")
            self.assertIs(failure.exception, error)
            self.assertIn("busy", stderr.getvalue())

        for message in (messages["en"]["sameMode"], "unexpected text from setup"):
            with self.assertRaises(subprocess.CalledProcessError):
                windows_setup(installer, folder, "/MANAGE=change", "/TYPE=remote", expect_busy=True)
        self.assertIn("sameMode", stderr.getvalue())
        self.assertNotIn("unexpected text", stderr.getvalue())

        message = messages["ru"]["busy"]
        error = subprocess.CalledProcessError(4, ["Setup.exe"])
        with self.assertRaises(subprocess.CalledProcessError):
            windows_setup(installer, folder, "/MANAGE=change", "/TYPE=remote", expect_busy=True)

        execute.side_effect = subprocess.CalledProcessError(7, ["Setup.exe"])
        with self.assertRaises(subprocess.CalledProcessError):
            windows_setup(installer, folder, "/MANAGE=change", "/TYPE=remote", expect_busy=True)

        execute.side_effect = None
        with self.assertRaisesRegex(ValueError, "занят"):
            windows_setup(installer, folder, "/MANAGE=change", "/TYPE=remote", expect_busy=True)
        windows_setup(installer, folder, "/TYPE=server")
        self.assertEqual(execute.call_count, 10)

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

    def test_whisper_requires_expected_archive(self):
        """Повреждённая загрузка не добавляет в поставку ни одного файла.
        Проверка не требует сети или исполняемых файлов Windows.
        """
        digest = "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b"
        (self.root / digest).write_bytes(b"corrupt")
        with self.assertRaises(ValueError):
            stage_whisper(self.backend / "whisper", self.root)
        self.assertFalse((self.backend / "whisper").exists())

    @patch("verify.http.client.HTTPConnection")
    @patch("verify.subprocess.Popen")
    def test_server_shutdown_status(self, start, connect):
        """Сервер успел сообщить о готовности, но завершился с ошибкой после EOF.
        Сборка должна остановиться и сохранить точный код завершения для диагностики.
        """
        child = start.return_value.__enter__.return_value
        child.poll.side_effect = [None, 42]
        child.wait.return_value = 42
        reply = connect.return_value.getresponse.return_value
        reply.status = 200
        reply.read.return_value = b'{"method":"window-key","configured":true}'

        with self.assertRaisesRegex(RuntimeError, "с кодом 42"):
            probe_server(self.backend, {"GRIGDESK_PORT": "12345"})
        child.stdin.close.assert_called_once_with()
        child.kill.assert_not_called()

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

    @patch("provision.sys.stderr", new_callable=StringIO)
    @patch("provision.time.sleep")
    @patch("provision.subprocess.run")
    def test_provide_go_modules(self, execute, pause, messages):
        """После тайм-аута DNS повторяем загрузку в ту же папку.
        Проверка и следующие шаги сборки работают без сети для модулей.
        """
        cache = self.root / "go modules"
        environment = self.root / "github-env"
        timeout = "dial tcp: lookup proxy.golang.org: i/o timeout"
        success = subprocess.CompletedProcess("go", 0, stderr="")
        execute.side_effect = [subprocess.CompletedProcess("go", 1, stderr=timeout), success, success]
        with patch.dict(os.environ, {"GITHUB_ENV": str(environment)}):
            provide_go_modules(cache)
        self.assertIn(timeout, messages.getvalue())
        pause.assert_called_once_with(2)
        self.assertEqual([call.args[0] for call in execute.call_args_list],
                         [["go", "mod", "download"]] * 2 + [["go", "mod", "verify"]])
        for call in execute.call_args_list:
            self.assertEqual(call.kwargs["env"]["GOMODCACHE"], str(cache))
        self.assertTrue(execute.call_args.kwargs["check"])
        self.assertEqual(execute.call_args.kwargs["env"]["GOPROXY"], "off")
        self.assertEqual(environment.read_text(encoding="utf-8").splitlines(),
                         [f"GOMODCACHE={cache}", "GOPROXY=off"])

    @patch("provision.sys.stderr", new_callable=StringIO)
    @patch("provision.time.sleep")
    @patch("provision.subprocess.run")
    def test_reject_unverified_modules(self, execute, pause, messages):
        """Непроверенный кэш не передаётся шагам с сертификатами.
        У сетевых ошибок есть предел, ошибка контрольной суммы окончательна.
        """
        environment = self.root / "github-env"
        with patch.dict(os.environ, {"GITHUB_ENV": str(environment)}):
            for reason, attempts in (("checksum mismatch\ni/o timeout", 1), ("unknown revision", 1),
                                     ("i/o timeout", 4)):
                execute.reset_mock()
                execute.return_value = subprocess.CompletedProcess("go", 1, stderr=reason)
                with self.assertRaises(subprocess.CalledProcessError):
                    provide_go_modules(self.root)
                self.assertEqual(execute.call_count, attempts)
                self.assertIn(reason, messages.getvalue())
            self.assertEqual([call.args[0] for call in pause.call_args_list], [2, 5, 10])
            execute.side_effect = [subprocess.CompletedProcess("go", 0), subprocess.CalledProcessError(1, "go")]
            with self.assertRaises(subprocess.CalledProcessError):
                provide_go_modules(self.root)
            self.assertFalse(environment.exists())

    def test_select_mac_drivers(self):
        """Для SQLite достаточно библиотек самого Qt. Драйверы сторонних СУБД
        не должны попасть в пакет с отсутствующими на целевой машине зависимостями.
        """
        drivers = self.root / "plugins/sqldrivers"
        drivers.mkdir(parents=True)
        for driver in ("sqlite", "sqlodbc", "sqlpsql", "sqlmimer"):
            (drivers / f"libq{driver}.dylib").touch()
        select_mac_drivers(self.root)
        select_mac_drivers(self.root)
        self.assertEqual([p.name for p in drivers.iterdir()], ["libqsqlite.dylib"])

    @patch.object(Path, "samefile", autospec=True)
    def test_mac_install_parent(self, samefile):
        """Foundation сокращает системные пути macOS с /private до /var и /tmp.
        Передаём такой путь установщику только для того же временного каталога.
        """
        for work in (Path("/Users/runner/work"), Path("/private/other/build")):
            self.assertEqual(mac_install_parent(work), work)
        samefile.assert_not_called()

        for directory in ("var/folders/qa/T", "tmp"):
            work = Path("/private") / directory / "gd-123"
            alias = Path("/") / directory / "gd-123"
            samefile.return_value = True
            self.assertEqual(mac_install_parent(work), alias)
            samefile.assert_called_with(alias, work)

            samefile.return_value = False
            with self.assertRaises(ValueError):
                mac_install_parent(work)

    @patch("package.sys.stderr", new_callable=StringIO)
    @patch("package.time.sleep")
    @patch("package.subprocess.run")
    def test_attach_image_busy(self, execute, pause, messages):
        """Временная занятость допускает новую попытку с побайтной копией DMG.
        Ошибку формата и постоянный отказ передаём вызывающему коду.
        """
        installer = self.root / "candidate.dmg"
        image = b"signed" * 200000
        installer.write_bytes(image)
        mount = self.root / "mount"
        busy = "hdiutil: attach failed - Resource temporarily unavailable\n"
        transient = subprocess.CompletedProcess("hdiutil", 1, stderr=busy)
        success = subprocess.CompletedProcess("hdiutil", 0, stderr="")
        execute.side_effect = [transient, success]
        self.assertEqual(attach_image(installer, mount), sha256(image).hexdigest())
        self.assertEqual(execute.call_count, 2)
        pause.assert_called_once_with(1)
        self.assertIn(busy, messages.getvalue())
        first, retry = [invocation.args[0] for invocation in execute.call_args_list]
        self.assertEqual(first[:-1], ["hdiutil", "attach", "-verify", "-readonly", "-nobrowse",
                                      "-mountpoint", mount])
        self.assertEqual(first[-1], installer)
        self.assertEqual(retry[:-1], first[:-1])
        self.assertFalse(retry[-1].samefile(installer))
        self.assertEqual(retry[-1].parent, mount.parent)
        self.assertEqual(retry[-1].read_bytes(), image)
        execute.reset_mock()
        pause.reset_mock()
        execute.side_effect = [subprocess.CompletedProcess("hdiutil", 1, stderr="no mountable file systems")]
        with self.assertRaises(subprocess.CalledProcessError):
            attach_image(installer, mount)
        self.assertEqual(execute.call_count, 1)
        pause.assert_not_called()
        execute.reset_mock()
        execute.side_effect = [transient] * 7
        with self.assertRaises(subprocess.CalledProcessError):
            attach_image(installer, mount)
        self.assertEqual(execute.call_count, 7)
        self.assertEqual(len({call.args[0][-1] for call in execute.call_args_list}), 3)
        self.assertEqual([invocation.args[0] for invocation in pause.call_args_list], [1, 2, 4, 8, 15, 30])
        execute.reset_mock()
        execute.side_effect = [transient, success]
        with patch("package.shutil.copyfileobj"), self.assertRaisesRegex(ValueError, "Копия DMG"):
            attach_image(installer, mount)
        self.assertEqual(execute.call_count, 1)

    @patch("package.sys.stderr", new_callable=StringIO)
    @patch("package.time.sleep")
    @patch("package.subprocess.run")
    def test_never_attach_over_existing_mount(self, execute, pause, messages):
        """Если команда успела подключить том, повтор поверх него исключён.
        Ошибка первой операции остаётся видна даже при занятом устройстве.
        """
        busy = "hdiutil: attach failed - Resource temporarily unavailable"
        execute.return_value = subprocess.CompletedProcess("hdiutil", 1, stderr=busy)
        (self.root / "candidate.dmg").write_bytes(b"image")
        with patch.object(Path, "is_mount", return_value=True):
            with self.assertRaises(subprocess.CalledProcessError):
                attach_image(self.root / "candidate.dmg", self.root / "mount")
        self.assertEqual(execute.call_count, 1)
        pause.assert_not_called()
        self.assertIn(busy, messages.getvalue())


if __name__ == "__main__":
    unittest.main()
