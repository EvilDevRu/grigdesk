package connection

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
)

// Снимок читается независимо от проверки связи. Основной mutex подключения
// может быть занят сетевым запросом, но здесь достаточно последнего выбора.
var preview struct {
	sync.Mutex
	port       int
	path       string
	generation uint64
}

// Порт различает локальные установки. Номер удалённого компьютера действует
// только до выхода, поэтому берём стабильный ключ его профиля, как у черновиков.
func (m *manager) previewPath(port int) string {
	if port == 0 || !filepath.IsAbs(m.dir) {
		return ""
	}
	key := "local_" + strconv.Itoa(port)
	if port < 0 {
		i := m.index(port)
		if i < 0 {
			return ""
		}
		key = m.saved.Remotes[i].storageKey()
	}
	return filepath.Join(m.dir, "preview-"+key+".json")
}

// Смена подключения отзывает и незавершённые записи прошлого окна.
// Доступ к файлу появляется только после успешного подключения.
func (m *manager) selectPreview() {
	preview.Lock()
	defer preview.Unlock()

	preview.generation++
	preview.port = m.activePort
	preview.path = m.previewPath(m.activePort)
	m.pruneLocalPreviews()
}

// Снимки прежних портов локального сервера больше не читает никто: чтение привязано
// к активному подключению. При смене порта убираем их, чтобы каталог данных не копил
// файлы до предела профиля на каждый когда-то использованный порт. Снимки других
// машин удаляет removePreview вместе с самой машиной, чужие имена не трогаем.
func (m *manager) pruneLocalPreviews() {
	if preview.port <= 0 || !filepath.IsAbs(m.dir) {
		return
	}

	entries, err := os.ReadDir(m.dir)
	if err != nil {
		return
	}

	current := filepath.Base(preview.path)
	for _, entry := range entries {
		name := entry.Name()
		digits := strings.TrimSuffix(strings.TrimPrefix(name, "preview-local_"), ".json")

		if name == current || digits == name || digits == "" || strings.Trim(digits, "0123456789") != "" {
			continue
		}

		_ = os.Remove(filepath.Join(m.dir, name))
	}
}

// ReadPreview не обращается к сети. Проверку формата и срока снимка
// выполняет получатель, ошибки чтения равносильны первому входу.
func ReadPreview(port int) []byte {
	preview.Lock()
	defer preview.Unlock()

	if preview.path == "" || preview.port != port {
		return nil
	}
	data, _ := readPrivateFile(preview.path)
	return data
}

// BeginPreview выдаёт право на запись только последнему запросу. Пока
// сервер готовит ответ, блокировку не держим. Ошибка диска не мешает окну.
func BeginPreview(port int) func([]byte) {
	preview.Lock()
	defer preview.Unlock()

	if preview.path == "" || preview.port != port {
		return nil
	}
	preview.generation++
	own := preview.generation

	return func(data []byte) {
		preview.Lock()
		defer preview.Unlock()

		if own != preview.generation {
			return
		}
		if len(data) == 0 || len(data) > profileLimit {
			_ = os.Remove(preview.path)
			return
		}
		_ = writePrivateFile(preview.path, data, false)
	}
}

// Смена доступа отзывает и снимок на диске, и результаты проверки,
// начатой с прежними данными. Следующий запрос сможет записать новый.
func ClearPreview(port int) {
	preview.Lock()
	defer preview.Unlock()

	if preview.path != "" && preview.port == port {
		preview.generation++
		_ = os.Remove(preview.path)
	}
}

// Удаляя компьютер, убираем и его список. При обычном отключении список
// понадобится для повторного входа. Удаление чужой машины не прерывает запись.
func (m *manager) removePreview(target int) {
	if target == here {
		target = m.local.port
	}
	path := m.previewPath(target)
	if path == "" {
		return
	}
	preview.Lock()
	defer preview.Unlock()

	if preview.path == path {
		preview.generation++
		preview.path = ""
	}
	_ = os.Remove(path)
}
