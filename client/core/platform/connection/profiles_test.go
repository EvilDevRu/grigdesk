package connection

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"grigdesk.local/tools/client/core/platform/transport"
)

// Используем содержимое, которое принимается с правами 0600. Меняем
// только права или способ доступа, чтобы не спутать причину отказа.
func TestReadProfilesPermissions(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, profileFile)
	data := []byte(`{"selected":"local","remotes":[]}`)
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := readProfiles(dir); err != nil {
		t.Fatal(err)
	}
	for _, mode := range []os.FileMode{0644, 0664} {
		if err := os.Chmod(path, mode); err != nil {
			t.Fatal(err)
		}
		if _, err := readProfiles(dir); err == nil {
			t.Errorf("Приняты права %04o", mode)
		}
	}
	target := path + ".real"
	if err := os.Rename(path, target); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(target, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, path); err != nil {
		t.Fatal(err)
	}
	if _, err := readProfiles(dir); err == nil {
		t.Fatal("Профиль прочитан по символической ссылке")
	}
}

// Каждая проверка портит одно поле или нарушает один предел.
// Разные пины не дают проверке дубликатов скрыть предел числа записей.
func TestReadProfilesValidation(t *testing.T) {
	valid := profile{
		Server: transport.Server{
			Host: "example.org",
			Port: 8140,
			Pin:  fmt.Sprintf("%064x", 1),
		},
		Name: "Сервер",
	}
	badHost, badPort, badPin, badName := valid, valid, valid, valid
	badHost.Host = "https://example.org"
	badPort.Port = 65536
	badPin.Pin = "bad"
	badName.Name = "Имя\nсервера"
	many := make([]profile, 257)
	for i := range many {
		many[i] = valid
		many[i].Pin = fmt.Sprintf("%064x", i)
	}

	for _, test := range []struct {
		name    string
		remotes []profile
		padding int
	}{
		{name: "размер", remotes: []profile{valid}, padding: 1 << 20},
		{name: "дубликат", remotes: []profile{valid, valid}},
		{name: "число записей", remotes: many},
		{name: "хост", remotes: []profile{badHost}},
		{name: "порт", remotes: []profile{badPort}},
		{name: "отпечаток", remotes: []profile{badPin}},
		{name: "имя", remotes: []profile{badName}},
	} {
		t.Run(test.name, func(t *testing.T) {
			dir := t.TempDir()
			data, err := json.Marshal(profiles{Selected: localID, Remotes: test.remotes})
			if err != nil {
				t.Fatal(err)
			}
			data = append(data, strings.Repeat(" ", test.padding)...)
			if err := os.WriteFile(filepath.Join(dir, profileFile), data, 0600); err != nil {
				t.Fatal(err)
			}
			if _, err := readProfiles(dir); err == nil {
				t.Fatal("Принят недействительный профиль")
			}
		})
	}
}

// Новый снимок доступен по прежнему имени, а открытый старый файл
// сохраняет свои байты. После публикации в каталоге нет временных файлов.
func TestSaveProfilesReplacesFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, profileFile)
	const previous = "старое содержимое"
	if err := os.WriteFile(path, []byte(previous), 0644); err != nil {
		t.Fatal(err)
	}
	old, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer old.Close()

	next := profiles{Selected: localID}
	if err := saveProfiles(dir, next); err != nil {
		t.Fatal(err)
	}
	if info, err := os.Stat(path); err != nil || info.Mode().Perm() != 0600 {
		t.Fatal("Режим нового файла отличается от 0600", info, err)
	}
	if saved, err := readProfiles(dir); err != nil || !reflect.DeepEqual(saved, next) {
		t.Fatal(saved, err)
	}
	if data, err := io.ReadAll(old); err != nil || string(data) != previous {
		t.Fatal("Прежний файл изменён через старый дескриптор", err)
	}
	if entries, err := os.ReadDir(dir); err != nil || len(entries) != 1 || entries[0].Name() != profileFile {
		t.Fatal("В каталоге должны остаться только профили", entries, err)
	}
}
