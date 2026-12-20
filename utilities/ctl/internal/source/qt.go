package source

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"

	"grigdesk.local/tools/shared/i18n"
	"grigdesk.local/tools/utilities/ctl/internal/service"
)

const qtReady = ".ctl-ready"

func qtBuildDir(root string) string {
	return filepath.Join(root, "bin", "qt-client")
}

// qtCMake выбирает CMake из подготовленного набора инструментов этой копии.
// Системная установка по-прежнему обнаруживается через PATH.
func qtCMake(root string) (string, error) {
	local := filepath.Join(root, "bin", "qt-toolchain", "bin", "cmake")
	if executable, err := exec.LookPath(local); err == nil {
		return executable, nil
	}
	return exec.LookPath("cmake")
}

// lockQtBuild держит каталог до окончания конфигурации и сборки либо до запуска клиента.
// Каталог остаётся на месте между сборками, поэтому повторный вызов использует тот же lock.
func lockQtBuild(dir string, mode int) (*os.File, error) {
	file, err := os.Open(dir)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(file.Fd()), mode|syscall.LOCK_NB); err != nil {
		_ = file.Close()
		return nil, err
	}
	return file, nil
}

func qtLockError(lang i18n.CLI, term service.Terminal, err error) int {
	if errors.Is(err, syscall.EWOULDBLOCK) {
		return term.Fail(lang.Text("qtClient.busy"), 1)
	}
	return term.Fail(err.Error(), 1)
}

// qt собирает нативный клиент в пределах checkout и проверяет итоговый файл.
// Метка готовности появляется только после успешной сборки бинарника и его Go-библиотеки.
func (runner *builder) qt(ctx context.Context) int {
	if runtime.GOOS != "linux" {
		return runner.term.Fail(runner.lang.Text("qtClient.linuxOnly"), 2)
	}

	root := runner.settings.Root
	cmake, err := qtCMake(root)
	if err != nil {
		return runner.term.Fail(runner.lang.Text("qtClient.noCMake"), 1)
	}

	dir := qtBuildDir(root)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return runner.term.Fail(err.Error(), 1)
	}
	lock, err := lockQtBuild(dir, syscall.LOCK_EX)
	if err != nil {
		return qtLockError(runner.lang, runner.term, err)
	}
	defer lock.Close()

	ready := filepath.Join(dir, qtReady)
	if err := os.Remove(ready); err != nil && !errors.Is(err, os.ErrNotExist) {
		return runner.term.Fail(err.Error(), 1)
	}
	if code := runner.step(ctx, "qt.configure", root, cmake, "-S", filepath.Join(root, "client"),
		"-B", dir, "-G", "Ninja", "-DCMAKE_BUILD_TYPE=Release", "-DBUILD_TESTING=OFF"); code != 0 {
		return code
	}
	build := []string{"--build", dir, "--target", "grigdesk-qt"}
	if runner.settings.Env["CMAKE_BUILD_PARALLEL_LEVEL"] == "" {
		build = append(build, "--parallel", "3")
	}
	if code := runner.step(ctx, "qt.build", root, cmake, build...); code != 0 {
		return code
	}
	if ctx.Err() != nil {
		return 130
	}

	app := filepath.Join(dir, "grigdesk-qt")
	if info, err := os.Stat(app); err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0o111 == 0 {
		return runner.term.Fail(runner.lang.Text("qtClient.missing"), 1)
	}
	if err := os.WriteFile(ready, nil, 0o644); err != nil {
		return runner.term.Fail(err.Error(), 1)
	}
	return runner.term.Say(strings.ReplaceAll(runner.lang.Text("qtClient.built"), "{path}", app))
}

// OpenQt запускает готовый клиент с локальным портом выбранной копии.
// Для клиента сервер является внешним процессом и может уже работать.
func OpenQt(settings service.Settings, term service.Terminal) int {
	lang := i18n.CLIForEnvironment(settings.Env)
	if runtime.GOOS != "linux" {
		return term.Fail(lang.Text("qtClient.linuxOnly"), 2)
	}

	dir := qtBuildDir(settings.Root)
	lock, err := lockQtBuild(dir, syscall.LOCK_SH)
	if errors.Is(err, os.ErrNotExist) {
		return term.Fail(lang.Text("qtClient.missing"), 1)
	}
	if err != nil {
		return qtLockError(lang, term, err)
	}
	defer lock.Close()

	if _, err := os.Stat(filepath.Join(dir, qtReady)); err != nil {
		return term.Fail(lang.Text("qtClient.missing"), 1)
	}
	if settings.Env["DISPLAY"] == "" && settings.Env["WAYLAND_DISPLAY"] == "" {
		return term.Fail(lang.Text("qtClient.noDisplay"), 1)
	}

	app := filepath.Join(dir, "grigdesk-qt")
	err = service.StartWindow(settings, app, "--local", settings.Port)
	if errors.Is(err, os.ErrNotExist) {
		return term.Fail(lang.Text("qtClient.missing"), 1)
	}
	if err != nil {
		return term.Fail(err.Error(), 1)
	}
	return term.Say(lang.Text("qtClient.opening"))
}
