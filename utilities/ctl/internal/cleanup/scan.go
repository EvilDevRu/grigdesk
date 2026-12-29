package cleanup

import (
	"errors"
	"os"
	"slices"
)

// childRoot проверяет принадлежность открытого каталога исходной записи.
// Инвентаризация и владелец сборочной блокировки не должны перейти на подмену.
func childRoot(parent *os.Root, name string, expected os.FileInfo) (*os.Root, error) {
	var err error
	if expected == nil {
		expected, err = parent.Lstat(name)
		if err != nil {
			return nil, err
		}
	}
	if !expected.IsDir() {
		return nil, errors.New("Каталог изменился.")
	}
	root, err := parent.OpenRoot(name)
	if err != nil {
		return nil, err
	}
	physical, statErr := root.Stat(".")
	if statErr != nil || !os.SameFile(expected, physical) {
		_ = root.Close()
		return nil, errors.New("Каталог изменился.")
	}
	return root, nil
}

// directoryNames получает устойчивый порядок обхода для отчёта.
// Один inode с несколькими именами относится к первой встреченной теме.
func directoryNames(root *os.Root) ([]string, error) {
	dir, err := root.Open(".")
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	names, err := dir.Readdirnames(-1)
	slices.Sort(names)
	return names, err
}
