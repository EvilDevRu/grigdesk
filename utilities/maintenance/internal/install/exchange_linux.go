package install

import (
	"errors"
	"os"
	"path/filepath"

	"golang.org/x/sys/unix"
)

// Обмен двух имён под одним родителем не оставляет промежутка без программы.
// При расхождении старого inode не даём вызывающему удалить подменённую папку.
func exchangeProgram(root, stage string, expected, prepared os.FileInfo) error {
	parent := filepath.Dir(root)
	fd, err := unix.Open(parent, unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if err != nil {
		return err
	}
	defer unix.Close(fd)
	current, err := os.Lstat(root)
	if err != nil || !os.SameFile(current, expected) || filepath.Dir(stage) != parent {
		return errors.New("installation_target_changed")
	}
	staged, err := os.Lstat(stage)
	if err != nil || !os.SameFile(staged, prepared) {
		return errors.New("installation_staging_changed")
	}
	return unix.Renameat2(fd, filepath.Base(root), fd, filepath.Base(stage), unix.RENAME_EXCHANGE)
}
