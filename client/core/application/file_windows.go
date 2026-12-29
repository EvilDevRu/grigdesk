package application

import (
	"os"

	"golang.org/x/sys/windows"
)

// Qt передаёт HANDLE открытого файла. Сохраняем ровно исходный доступ,
// копия принадлежит запросу и не наследуется дочерними процессами.
func duplicateFile(fd int, name string) (*os.File, error) {
	current := windows.CurrentProcess()
	var copy windows.Handle
	err := windows.DuplicateHandle(current, windows.Handle(fd), current, &copy,
		0, false, windows.DUPLICATE_SAME_ACCESS)
	if err != nil {
		return nil, err
	}
	return os.NewFile(uintptr(copy), name), nil
}
