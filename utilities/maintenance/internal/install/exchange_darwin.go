package install

import (
	"errors"
	"os"
)

// Этот путь использует только Linux bootstrap. В нативном пакете macOS
// заменой папки командует приложение из подписанного образа.
func exchangeProgram(root, stage string, expected, prepared os.FileInfo) error {
	return errors.New("installation_arguments_invalid")
}
