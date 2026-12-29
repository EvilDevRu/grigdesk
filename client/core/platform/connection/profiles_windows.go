package connection

import (
	"os"

	"golang.org/x/sys/windows"
)

// Список подключений находится в AppData владельца, закрытый ключ хранится отдельно.
// Открываем сам объект, чтобы переадресация NTFS не подменила список при чтении.
func openProfile(path string) (*os.File, error) {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	handle, err := windows.CreateFile(name, windows.GENERIC_READ, windows.FILE_SHARE_READ,
		nil, windows.OPEN_EXISTING, windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return nil, err
	}
	var stat windows.ByHandleFileInformation
	err = windows.GetFileInformationByHandle(handle, &stat)
	if err != nil || stat.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 || stat.NumberOfLinks != 1 {
		windows.CloseHandle(handle)
		return nil, os.ErrInvalid
	}
	return os.NewFile(uintptr(handle), path), nil
}

func profileMode(info os.FileInfo) bool {
	return info.Mode().IsRegular()
}
