// Package desktop описывает взаимное расположение окна и серверного комплекта.
// Команды берутся только из каталога установки, без поиска по PATH.
package desktop

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

type Backend struct {
	Root    string
	Node    string
	Entry   string
	Factory string
}

// Установка remote не содержит backend. Запуск из другой папки или с подменённым
// компонентом не должен подбирать случайный Node или фабрику на компьютере.
func Find() (Backend, error) {
	file, err := os.Executable()
	if err != nil {
		return Backend{}, err
	}
	file, err = filepath.EvalSymlinks(file)
	if err != nil {
		return Backend{}, err
	}
	return resolve(file, runtime.GOOS)
}

// Раскладка фиксирована упаковщиком и проверяется до запуска любого файла.
// Отсутствие одного файла в присутствующем сервере означает повреждённую установку.
func resolve(file, platform string) (Backend, error) {
	var suffix, extension string
	switch platform {
	case "windows":
		suffix = filepath.Join("client", "GrigDesk.exe")
		extension = ".exe"
	case "darwin":
		suffix = filepath.Join("GrigDesk.app", "Contents", "MacOS", "GrigDesk")
	default:
		return Backend{}, os.ErrNotExist
	}
	suffix = string(filepath.Separator) + suffix
	if !strings.HasSuffix(file, suffix) {
		return Backend{}, os.ErrNotExist
	}
	root := filepath.Join(strings.TrimSuffix(file, suffix), "backend")
	if _, err := os.Lstat(root); err != nil {
		return Backend{}, err
	}
	result := Backend{
		Root:    root,
		Node:    filepath.Join(root, "runtime", "node", "bin", "node"+extension),
		Entry:   filepath.Join(root, "server", "desktop.cjs"),
		Factory: filepath.Join(root, "engine", "bin", "factory"+extension),
	}
	for _, name := range []string{result.Node, result.Entry, result.Factory} {
		physical, err := filepath.EvalSymlinks(name)
		if err != nil || physical != name {
			return Backend{}, os.ErrInvalid
		}
		info, err := os.Stat(name)
		if err != nil || !info.Mode().IsRegular() {
			return Backend{}, os.ErrInvalid
		}
	}
	return result, nil
}
