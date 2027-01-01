package connection

import (
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"

	"grigdesk.local/tools/client/core/platform/transport"
)

const localID = "local"
const disconnected = "none"
const profileFile = "computers.json"
const profileLimit = 1 << 20

type profile struct {
	transport.Server
	Name   string `json:"name"`
	Routes string `json:"routes,omitempty"`
}

type profiles struct {
	Selected    string    `json:"selected"`
	HiddenLocal bool      `json:"hiddenLocal,omitempty"`
	Remotes     []profile `json:"remotes"`
}

// Помимо публичных полей допустим зашифрованный маршрут. Повреждение файла
// не даёт молча открыть локальную машину вместо выбранного ранее сервера.
func readProfiles(dir string) (profiles, error) {
	data, err := readPrivateFile(filepath.Join(dir, profileFile))
	if errors.Is(err, os.ErrNotExist) {
		return profiles{}, nil
	}
	if err != nil {
		return profiles{}, err
	}

	var saved profiles
	if json.Unmarshal(data, &saved) != nil || len(saved.Remotes) > 256 {
		return profiles{}, os.ErrInvalid
	}

	seen := map[string]bool{localID: !saved.HiddenLocal, disconnected: true}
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
	if len(next.Remotes) > 256 {
		return os.ErrInvalid
	}
	data, err := json.Marshal(next)
	if err != nil {
		return os.ErrInvalid
	}
	return writePrivateFile(filepath.Join(dir, profileFile), data)
}

var legacyPreview = regexp.MustCompile(`^preview-(local_[1-9][0-9]{0,4}|[a-f0-9]{64})\.json$`)

// Прежние версии сохраняли меню моделей рядом со списком машин.
// Убираем только файлы кэша старого формата, не загружая их содержимое.
func removeLegacyPreviews(dir string) {
	if !filepath.IsAbs(dir) {
		return
	}

	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}

	for _, entry := range entries {
		if entry.Type().IsRegular() && legacyPreview.MatchString(entry.Name()) {
			_ = os.Remove(filepath.Join(dir, entry.Name()))
		}
	}
}

// Список машин читаем только из обычного файла профиля.
// Ограничение повторяется при чтении на случай изменения размера после открытия.
func readPrivateFile(path string) ([]byte, error) {
	file, err := openProfile(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()

	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || !profileMode(info) || info.Size() > profileLimit {
		return nil, os.ErrInvalid
	}
	data, err := io.ReadAll(io.LimitReader(file, profileLimit+1))
	if err != nil || len(data) > profileLimit {
		return nil, os.ErrInvalid
	}
	return data, nil
}

// Файл становится виден только после записи и успешного закрытия.
// До замены списка машин дожидаемся сброса его содержимого на диск.
func writePrivateFile(path string, data []byte) error {
	if len(data) > profileLimit {
		return os.ErrInvalid
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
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
	return os.Rename(file.Name(), path)
}
