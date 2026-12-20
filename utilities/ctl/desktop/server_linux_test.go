//go:build linux && !android

package desktop

import (
	"os"
	"path/filepath"
	"testing"
)

// Обычный файл владельца принимаем. Те же байты с доступом на запись
// для группы или других пользователей не могут настроить запуск.
func TestSettingsPermissions(t *testing.T) {
	path := filepath.Join(t.TempDir(), ".env")
	if err := os.WriteFile(path, []byte("GRIGDESK_PORT=8123\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if settings, err := Settings(path); err != nil || settings["GRIGDESK_PORT"] != "8123" {
		t.Fatal(settings, err)
	}
	for _, mode := range []os.FileMode{0664, 0602} {
		if err := os.Chmod(path, mode); err != nil {
			t.Fatal(err)
		}
		if _, err := Settings(path); err == nil {
			t.Errorf("Настройки прочитаны с правами %04o", mode)
		}
	}
}

// Проверяем настройку пути из файла и сохранение уже записанных строк.
// При первом открытии активный файл должен быть доступен только владельцу.
func TestServerLogAppend(t *testing.T) {
	home := t.TempDir()
	path := filepath.Join(home, "custom", "server.log")
	t.Setenv("GRIGDESK_LOG", "")
	if err := os.Unsetenv("GRIGDESK_LOG"); err != nil {
		t.Fatal(err)
	}
	settings := map[string]string{"GRIGDESK_LOG": path}
	for _, line := range []string{"первая строка\n", "вторая строка\n"} {
		file, err := OpenServerLog(home, settings)
		if err != nil {
			t.Fatal(err)
		}
		_, err = file.WriteString(line)
		closeErr := file.Close()
		if err != nil || closeErr != nil {
			t.Fatal(err, closeErr)
		}
	}
	if data, err := os.ReadFile(path); err != nil || string(data) != "первая строка\nвторая строка\n" {
		t.Fatal("Журнал должен дополняться", err)
	}
	if info, err := os.Stat(path); err != nil || info.Mode().Perm() != 0600 {
		t.Fatal("Режим журнала отличается от 0600", info, err)
	}
}

// Граница 10 МиБ включительна. На следующем открытии больший файл
// переезжает в .1 целиком, а новые строки идут в новый приватный файл.
func TestServerLogRotation(t *testing.T) {
	home := t.TempDir()
	path := filepath.Join(home, "server.log")
	t.Setenv("GRIGDESK_LOG", path)
	settings := map[string]string{"GRIGDESK_LOG": filepath.Join(home, "unused")}
	writeLogSize(t, home, settings, serverLogLimit)
	writeLogSize(t, home, settings, serverLogLimit+1)
	if _, err := os.Stat(path + ".1"); !os.IsNotExist(err) {
		t.Fatal("Журнал на границе лимита ротирован", err)
	}
	previous, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}

	writeLogSize(t, home, settings, 0)
	if archive, err := os.Stat(path + ".1"); err != nil || !os.SameFile(previous, archive) ||
		archive.Size() != serverLogLimit+1 {
		t.Fatal("Утерян предыдущий журнал", archive, err)
	}
	if current, err := os.Stat(path); err != nil || os.SameFile(previous, current) ||
		current.Size() != 0 || current.Mode().Perm() != 0600 {
		t.Fatal("При ротации не создан новый приватный журнал", current, err)
	}
}

// Разреженный файл доводит журнал до границы без записи 10 МиБ.
// Каждый вызов закрывает дескриптор, как при завершении отдельного старта.
func writeLogSize(t *testing.T, home string, settings map[string]string, size int64) {
	t.Helper()
	file, err := OpenServerLog(home, settings)
	if err != nil {
		t.Fatal(err)
	}
	err = file.Truncate(size)
	if closeErr := file.Close(); err != nil || closeErr != nil {
		t.Fatal(err, closeErr)
	}
}
