package service

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"syscall"
)

const QtReady = ".ctl-ready"

func QtBuildDir(root string) string {
	return filepath.Join(root, "bin", "qt-client")
}

func executable(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.Mode().IsRegular() && info.Mode().Perm()&0o111 != 0
}

// Готовность клиента требует обе части сборки. После ошибки компоновки
// в каталоге может оставаться исполняемый файл от предыдущего запуска.
func QtFilesReady(root string) bool {
	dir := QtBuildDir(root)
	return executable(filepath.Join(dir, "grigdesk-qt")) && regular(filepath.Join(dir, "libgrigdesk_core.so"))
}

func QtAvailable(root string) bool {
	return regular(filepath.Join(QtBuildDir(root), QtReady)) && QtFilesReady(root)
}

// Поиск окна сверяет файл запуска именно этой копии в Linux.
// Совпадения имени процесса или порта недостаточно для состояния «открыто».
func ReadWindow(settings Settings) WindowState {
	if settings.Registered != "" {
		if settings.Registered == "server" {
			return WindowState{State: "not_installed"}
		}
		return WindowState{State: "unknown"}
	}

	app := filepath.Join(QtBuildDir(settings.Root), "grigdesk-qt")
	if settings.Portable {
		app = filepath.Join(settings.Root, "GrigDesk")
	} else if !QtAvailable(settings.Root) {
		return WindowState{State: "not_installed"}
	}

	file, err := os.Stat(app)
	if err != nil || !executable(app) {
		return WindowState{State: "not_installed"}
	}

	entries, err := os.ReadDir("/proc")
	if err != nil {
		return WindowState{State: "unknown"}
	}
	for _, entry := range entries {
		if _, err := strconv.Atoi(entry.Name()); err != nil {
			continue
		}
		image, err := os.Stat(filepath.Join("/proc", entry.Name(), "exe"))
		if err == nil && os.SameFile(image, file) {
			return WindowState{State: "open"}
		}
	}
	return WindowState{State: "closed"}
}

// Переносимый комплект содержит точку входа в собственном корне.
// Самостоятельный запуск не подменяет выбранную пользователем машину.
func OpenPortableWindow(settings Settings, term Terminal) int {
	if settings.Env["DISPLAY"] == "" && settings.Env["WAYLAND_DISPLAY"] == "" {
		return term.Fail("Нет графического сеанса", 1)
	}

	app := filepath.Join(settings.Root, "GrigDesk")
	if !executable(app) {
		return term.Fail("В комплекте нет окна GrigDesk.", 1)
	}
	if err := StartWindow(settings, app); err != nil {
		return term.Fail(err.Error(), 1)
	}
	return term.Say("Окно открывается")
}

// StartWindow отделяет графический процесс от терминала.
// Из файла настроек передаём только явный путь ключа местного сервера.
func StartWindow(settings Settings, app string, argv ...string) error {
	command := exec.Command(app, argv...)
	command.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if settings.WindowKey != "" {
		command.Env = append(os.Environ(), "GRIGDESK_WINDOW_KEY_PATH="+settings.WindowKey)
	}
	if err := command.Start(); err != nil {
		return err
	}

	// Меню может жить дольше окна. Забираем статус завершения в фоне,
	// чтобы не оставлять зомби и сразу вернуть управление пользователю.
	go command.Wait()
	return nil
}
