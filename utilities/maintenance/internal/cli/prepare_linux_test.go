package cli

import (
	"os"
	"path/filepath"
	"testing"

	"grigdesk.local/tools/utilities/internal/installation"
	"grigdesk.local/tools/utilities/maintenance/internal/install"
)

// Другая копия даже с теми же путями не должна получить задание.
// Отказ нужен до чтения индекса и создания файлов обновления.
func TestMaintenanceChangedBeforePrepare(t *testing.T) {
	home := t.TempDir()
	root := filepath.Join(home, "program")
	if err := os.Mkdir(root, 0o700); err != nil {
		t.Fatal(err)
	}
	receipt := installation.Receipt{
		Format: 1, InstallationID: installation.UUID(), UID: os.Getuid(), Root: root,
		Mode: "remote", Channel: "release", DataHome: home + "/data", UserData: home + "/user",
	}
	original, err := installation.JSONBytes(receipt)
	if err != nil {
		t.Fatal(err)
	}
	selection := install.Options{
		Root: root, Mode: receipt.Mode, Action: "update", ReceiptSHA: installation.Hash(original),
		DataHome: receipt.DataHome, UserData: receipt.UserData,
	}

	receipt.InstallationID = installation.UUID()
	replaced, err := installation.JSONBytes(receipt)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "installation.json"), replaced, 0o600); err != nil {
		t.Fatal(err)
	}
	err = prepareUpdate(t.Context(), selection)
	if err == nil || err.Error() != "installation_selection_changed" {
		t.Fatal("Обновление не обнаружило замену установки", err)
	}
	if _, err := os.Lstat(filepath.Join(root, "update")); !os.IsNotExist(err) {
		t.Fatal("Началась запись в другую установку", err)
	}
}
