//go:build !windows

package connection

import (
	"os"
	"syscall"
)

func openProfile(path string) (*os.File, error) {
	return os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
}

func profileMode(info os.FileInfo) bool {
	return info.Mode().Perm()&0077 == 0
}
