package connection

import (
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"syscall"

	"grigdesk.local/tools/client/core/platform/transport"
)

const localID = "local"
const profileFile = "computers.json"
const profileLimit = 1 << 20

type profile struct {
	transport.Server
	Name   string `json:"name"`
	Routes string `json:"routes,omitempty"`
}

type profiles struct {
	Selected string    `json:"selected"`
	Remotes  []profile `json:"remotes"`
}

// Номера нужны только внутри процесса. Добавление машины не меняет номер
// уже открытого транспорта, а повторная привязка узнаётся по пину.
func (p profiles) find(id string) (profile, int) {
	for index, item := range p.Remotes {
		if item.Pin == id {
			return item, -index - 1
		}
	}
	return profile{}, -len(p.Remotes) - 1
}

// Помимо публичных полей допустим зашифрованный маршрут. Повреждение файла
// не даёт молча открыть локальную машину вместо выбранного ранее сервера.
func readProfiles(dir string) (profiles, error) {
	file, err := os.OpenFile(filepath.Join(dir, profileFile), os.O_RDONLY|syscall.O_NOFOLLOW|
		syscall.O_NONBLOCK, 0)
	if errors.Is(err, os.ErrNotExist) {
		return profiles{}, nil
	}
	if err != nil {
		return profiles{}, err
	}
	defer file.Close()

	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 || info.Size() > profileLimit {
		return profiles{}, os.ErrInvalid
	}
	var saved profiles
	data, err := io.ReadAll(io.LimitReader(file, profileLimit+1))
	if err != nil || len(data) > profileLimit || json.Unmarshal(data, &saved) != nil ||
		len(saved.Remotes) > 256 {
		return profiles{}, os.ErrInvalid
	}

	seen := map[string]bool{localID: true}
	for _, entry := range saved.Remotes {
		if seen[entry.Pin] || !entry.Valid() || !transport.ValidName(entry.Name) {
			return profiles{}, os.ErrInvalid
		}
		seen[entry.Pin] = true
	}
	if !seen[saved.Selected] {
		return profiles{}, os.ErrInvalid
	}
	return saved, nil
}

// Сначала сохраняем новый выбор рядом с прежним. Ошибка записи оставляет
// активным старый профиль и не обрывает уже открытые подписки.
func saveProfiles(dir string, next profiles) error {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	if len(next.Remotes) > 256 {
		return os.ErrInvalid
	}
	data, err := json.Marshal(next)
	if err != nil || len(data) > profileLimit {
		return os.ErrInvalid
	}
	file, err := os.CreateTemp(dir, ".computers-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())

	_, err = file.Write(data)
	if err == nil {
		err = file.Sync()
	}
	if closing := file.Close(); err == nil {
		err = closing
	}
	if err != nil {
		return err
	}
	return os.Rename(file.Name(), filepath.Join(dir, profileFile))
}
