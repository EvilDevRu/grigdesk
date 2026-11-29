package runner

import (
	"fmt"
	"os"

	"grigdesk.local/tools/utilities/factory/internal/host"
)

// readRetained читает закрытый по владению поток из того же файла, куда писал хост.
// Имя и метаданные сверяются до и после чтения; файл по имени не открывается.
func (logs *runtimeLogs) readRetained(name string, file *os.File, limit int64) ([]byte, error) {
	before, err := file.Stat()
	if err != nil || !before.Mode().IsRegular() || !host.FileOwner(file, before) ||
		!host.PrivateMode(file, before, 0600) || !host.SingleLink(file, before) {
		return nil, fmt.Errorf("не удалось подтвердить файл потока %s", name)
	}
	if !logs.sameLog(name, before) {
		return nil, fmt.Errorf("изменилось имя файла потока %s", name)
	}
	if before.Size() > limit {
		// Большой поток остаётся доступен для диагностики в журнале.
		return nil, nil
	}
	data := make([]byte, before.Size())
	if len(data) > 0 {
		if _, err := file.ReadAt(data, 0); err != nil {
			return nil, fmt.Errorf("не удалось прочитать поток %s: %w", name, err)
		}
	}
	after, err := file.Stat()
	if err != nil || !os.SameFile(before, after) || !host.SingleLink(file, after) ||
		before.Size() != after.Size() || before.Mode() != after.Mode() ||
		!before.ModTime().Equal(after.ModTime()) || !logs.sameLog(name, after) {
		return nil, fmt.Errorf("файл потока %s изменился во время чтения", name)
	}
	return data, nil
}

// sameLog связывает имя файла и видимый каталог запуска с удержанными объектами.
// При замене родителя найденный в нём новый лог не принадлежит этому запуску.
func (logs *runtimeLogs) sameLog(name string, info os.FileInfo) bool {
	named, err := logs.root.Lstat(name)
	if err != nil || !named.Mode().IsRegular() || !os.SameFile(info, named) {
		return false
	}
	retained, err := logs.root.Stat(".")
	if err != nil {
		return false
	}
	visible, err := os.Lstat(logs.root.Name())
	return err == nil && visible.IsDir() && os.SameFile(retained, visible)
}
