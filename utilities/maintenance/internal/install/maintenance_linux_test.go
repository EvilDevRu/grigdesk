package install

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"grigdesk.local/tools/utilities/internal/installation"
)

// Соседние inode выше предела точности float64 должны различаться и после
// повторного открытия записи. Иначе нельзя надёжно выбрать папку очистки.
func TestMaintenanceProfileIdentity(t *testing.T) {
	file := filepath.Join(t.TempDir(), registrationPath)
	record := registration{
		Data:    installation.Identity{Dev: 1, Ino: 1 << 60},
		Profile: installation.Identity{Dev: 1, Ino: 1<<60 + 1},
	}
	if err := publishPrivateRecord(file, record); err != nil {
		t.Fatal(err)
	}
	data, err := installation.ReadOwnedOrdinary(file, 4096)
	if err != nil {
		t.Fatal(err)
	}
	var decoded registration
	if err := json.Unmarshal(data, &decoded); err != nil || decoded != record {
		t.Fatal("Потеряны точные номера папок", decoded, err)
	}
}

// Если добавление новой регистрации не состоялось, исходные команды и
// символическая ссылка на службу должны вернуться под своими именами.
func TestMaintenanceRollback(t *testing.T) {
	dir := t.TempDir()
	unit := filepath.Join(dir, "grigdesk-server.service")
	link := filepath.Join(dir, "default.target.wants", filepath.Base(unit))
	before := publication{Path: unit, Bytes: []byte("service"), Mode: 0o600}
	after := publication{Path: filepath.Join(dir, "grigdesk"), Bytes: []byte("launcher"), Mode: 0o755}
	if err := installation.PublishFile(unit, before.Bytes, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Dir(link), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("../grigdesk-server.service", link); err != nil {
		t.Fatal(err)
	}
	var pending changes
	if err := pending.reconcile([]publication{before}, []publication{after}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(link); !os.IsNotExist(err) {
		t.Fatal("Ссылка не снята при смене режима", err)
	}
	if err := pending.finish(false); err != nil {
		t.Fatal(err)
	}
	if text, err := os.ReadFile(unit); err != nil || string(text) != "service" {
		t.Fatal("Прежняя служба потеряна", err)
	}
	if path, err := os.Readlink(link); err != nil || path != "../grigdesk-server.service" {
		t.Fatal("Ссылка автозапуска не восстановлена", err)
	}
	if _, err := os.Lstat(after.Path); !os.IsNotExist(err) {
		t.Fatal("При отмене остался новый ярлык", err)
	}
}

// Путь временной папки мог измениться после скачивания пакета.
// Обмен обязан отклонить замену до перемещения рабочей установки.
func TestMaintenanceChangedStage(t *testing.T) {
	dir := t.TempDir()
	root := filepath.Join(dir, "installed")
	stage := filepath.Join(dir, "staging")
	for _, path := range []string{root, stage} {
		if err := os.Mkdir(path, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	original, err := os.Lstat(root)
	if err != nil {
		t.Fatal(err)
	}
	prepared, err := os.Lstat(stage)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(stage, stage+"-old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(stage, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := exchangeProgram(root, stage, original, prepared); err == nil {
		t.Fatal("Установщик принял подмену временной папки после скачивания")
	}
	if current, err := os.Lstat(root); err != nil || !os.SameFile(original, current) {
		t.Fatal("Путь рабочей установки изменился", err)
	}
}
