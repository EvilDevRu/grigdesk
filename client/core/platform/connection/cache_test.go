package connection

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"grigdesk.local/tools/client/core/platform/transport"
)

// Одинаковый адрес и порядковый номер профиля после перезапуска не дают
// новой машине права получить список прежней. Порт демо всегда пуст.
func TestPreviewMachines(t *testing.T) {
	m := testManager(t)
	t.Cleanup(func() { Configure("", 0, nil) })
	a := profile{Server: transport.Server{Pin: strings.Repeat("a", 64)}}
	b := profile{Server: transport.Server{Pin: strings.Repeat("b", 64)}}
	m.saved.Remotes = []profile{a, b}
	m.activePort = m.number(a.Pin)
	m.selectPreview()
	save := BeginPreview(-1)
	if save == nil {
		t.Fatal("Недоступен снимок активного подключения")
	}
	save([]byte("first"))
	path := m.previewPath(-1)
	if info, err := os.Stat(path); err != nil || !profileMode(info) || strings.Contains(path, a.Pin) {
		t.Fatal("Неверное имя или права снимка")
	}
	late := BeginPreview(-1)

	m.numbers = nil
	m.saved.Remotes = []profile{b, a}
	m.activePort = m.number(b.Pin)
	m.selectPreview()
	late([]byte("late"))
	if ReadPreview(-1) != nil || ReadPreview(-2) != nil || BeginPreview(-2) != nil {
		t.Fatal("Подключению достался чужой каталог")
	}

	m.activePort = m.number(a.Pin)
	m.selectPreview()
	if string(ReadPreview(-2)) != "first" {
		t.Fatal("Перестановка профилей потеряла каталог")
	}
	m.activePort = 0
	m.selectPreview()
	if ReadPreview(-2) != nil || ReadPreview(0) != nil || BeginPreview(0) != nil {
		t.Fatal("После отключения доступен снимок")
	}
}

// Окончившийся позже ответ не отменяет следующую проверку или сброс.
// Отдельные локальные установки не делят один снимок.
func TestPreviewWrites(t *testing.T) {
	m := testManager(t)
	t.Cleanup(func() { Configure("", 0, nil) })
	m.activePort = 8001
	m.selectPreview()
	first := BeginPreview(8001)
	second := BeginPreview(8001)
	second([]byte("new"))
	first([]byte("old"))
	if string(ReadPreview(8001)) != "new" {
		t.Fatal("Поздний ответ заменил новый")
	}
	m.activePort = 8002
	m.selectPreview()
	if ReadPreview(8002) != nil {
		t.Fatal("Снимок прочитан с другого порта")
	}
	m.activePort = 8001
	m.selectPreview()
	late := BeginPreview(8001)
	ClearPreview(8001)
	late([]byte("old"))
	if ReadPreview(8001) != nil {
		t.Fatal("Ответ вернул отозванный снимок")
	}

	save := BeginPreview(8001)
	save([]byte("bounded"))
	oversized := BeginPreview(8001)
	oversized(make([]byte, profileLimit+1))
	if ReadPreview(8001) != nil {
		t.Fatal("Слишком большой снимок должен убрать старый")
	}
}

// Снимки прежних портов локального сервера при смене порта убираются: их больше
// никто не прочитает. Снимок другой машины и чужие имена в каталоге остаются.
func TestPreviewPrunesLocalPorts(t *testing.T) {
	m := testManager(t)
	t.Cleanup(func() { Configure("", 0, nil) })
	m.saved.Remotes = []profile{{Server: transport.Server{Pin: strings.Repeat("a", 64)}}}
	m.activePort = 8001
	m.selectPreview()
	stale := m.previewPath(8001)
	if err := writePrivateFile(stale, []byte("old"), false); err != nil {
		t.Fatal(err)
	}
	remote := m.previewPath(-1)
	if err := writePrivateFile(remote, []byte("remote"), false); err != nil {
		t.Fatal(err)
	}
	foreign := filepath.Join(m.dir, "preview-local_notes.json")
	if err := os.WriteFile(foreign, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}

	m.activePort = 8002
	m.selectPreview()

	if _, err := os.Stat(stale); !os.IsNotExist(err) {
		t.Fatal("Снимок прежнего порта остался в каталоге данных")
	}
	if data, err := os.ReadFile(remote); err != nil || string(data) != "remote" {
		t.Fatal("Затронут снимок другой машины")
	}
	if _, err := os.Stat(foreign); err != nil {
		t.Fatal("Удалено чужое имя")
	}
	if string(ReadPreview(8002)) != "" || BeginPreview(8002) == nil {
		t.Fatal("Новый порт не получил свой снимок")
	}
}

// Удаление чужой машины не должно отозвать запись текущего окна.
// После удаления самой активной машины поздний ответ не восстанавливает файл.
func TestRemovePreview(t *testing.T) {
	m := testManager(t)
	t.Cleanup(func() { Configure("", 0, nil) })
	m.local.port = 8001
	m.activePort = 8001
	m.current = here
	m.saved.Selected = localID
	m.saved.Remotes = []profile{{Server: transport.Server{Pin: strings.Repeat("a", 64)}}}
	m.selectPreview()
	remote := m.previewPath(-1)
	if err := writePrivateFile(remote, []byte("remote"), false); err != nil {
		t.Fatal(err)
	}
	save := BeginPreview(8001)
	if reply := m.leave(Query{Kind: "remove", Target: -1}); reply.Error != "" {
		t.Fatal(reply.Error)
	}
	save([]byte("local"))
	if _, err := os.Stat(remote); !os.IsNotExist(err) || string(ReadPreview(8001)) != "local" {
		t.Fatal("Удаление другого компьютера затронуло активный снимок или сохранило старый")
	}

	local := m.previewPath(8001)
	late := BeginPreview(8001)
	if reply := m.leave(Query{Kind: "remove", Target: here}); reply.Error != "" {
		t.Fatal(reply.Error)
	}
	late([]byte("late"))
	if _, err := os.Stat(local); !os.IsNotExist(err) {
		t.Fatal("Поздний ответ восстановил файл удалённой машины")
	}
}
