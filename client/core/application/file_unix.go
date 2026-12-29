//go:build !windows

package application

import (
	"os"

	"golang.org/x/sys/unix"
)

// У запроса своя копия дескриптора. Признак close-on-exec
// устанавливаем при копировании, до возможного запуска сервера.
func duplicateFile(fd int, name string) (*os.File, error) {
	copy, err := unix.FcntlInt(uintptr(fd), unix.F_DUPFD_CLOEXEC, 0)
	if err != nil {
		return nil, err
	}
	return os.NewFile(uintptr(copy), name), nil
}
