package chats

import (
	"strings"
	"testing"
	"time"

	"grigdesk.local/tools/client/core/internal/chat"
)

// Подготовку каталога ждут и видимые карточки, и список работающих чатов.
// Догрузке по курсору и остальным операциям дополнительное время не нужно.
func TestListTimeout(t *testing.T) {
	for _, filter := range []string{"", "working"} {
		q := Query{Kind: "list", Filter: filter}
		if Timeout(q) != 5*time.Minute {
			t.Fatal("Недостаточно времени для первой страницы", filter)
		}

		q.Cursor = "next"
		if Timeout(q) != 15*time.Second {
			t.Fatal("Изменился срок догрузки списка")
		}
	}

	for _, kind := range []string{"new", "options"} {
		if Timeout(Query{Kind: kind}) != 5*time.Minute {
			t.Fatal("Недостаточно времени для проверки модели чата", kind)
		}
	}
	if Timeout(Query{Kind: "history"}) != 15*time.Second {
		t.Fatal("Изменился срок чтения переписки")
	}
}

// Веб-черновик не должен попасть в Qt даже со старого сервера.
// При поиске в архиве фрагмент совпадения важнее последней реплики.
func TestListPreviews(t *testing.T) {
	data := []byte(`{
		"listProtocol": 2,
		"historyWindowProtocol": 1,
		"page": {"hasMore": false},
		"sessions": [],
		"archived": [
			{"id": "plain", "previewSource": "Ответ"},
			{"id": "draft", "hasDraft": true, "previewSource": "!!!", "messagePreview": "Вопрос"},
			{"id": "legacy", "hasDraft": true, "previewSource": "!!!"},
			{
				"id": "match",
				"hasDraft": true,
				"previewSource": "!!!",
				"messagePreview": "Вопрос",
				"snippetSource": "Совпадение"
			}
		]
	}`)

	page := decodeList(data, Query{Archived: true})
	rows, ok := page.Rows.([]chat.Head)
	want := []string{"Ответ", "Вопрос", "", "Совпадение"}
	if !ok || len(rows) != len(want) {
		t.Fatal("Не прочитаны карточки архива", page.Error)
	}

	for i, row := range rows {
		if row.Preview != want[i] {
			t.Errorf("%s: превью %q, ожидалось %q", row.ID, row.Preview, want[i])
		}
	}
}

// Демо не должно зависеть от наличия приватного профиля или запущенного сервера.
// Проверяем поиск внутри реплики, порядок порций и отказ от неверного курсора.
func TestDemo(t *testing.T) {
	t.Setenv("GRIGDESK_WINDOW_KEY_PATH", "")
	ctx := t.Context()
	result := Handle(ctx, 0, Query{Kind: "list", Search: "ПОВОРОТ"})
	if result.Error != "" || len(result.Rows.([]chat.Head)) != 1 {
		t.Fatal(result)
	}

	id := result.Rows.([]chat.Head)[0].ID
	query := Query{Kind: "history", ChatID: id}
	recent := Handle(ctx, 0, query)
	if recent.Cursor == "" || len(recent.Rows.([]chat.HistoryRow)) != 5 {
		t.Fatal(recent)
	}

	query.Cursor = recent.Cursor
	older := Handle(ctx, 0, query)
	if older.Cursor != "" || len(older.Rows.([]chat.HistoryRow)) != 3 ||
		older.Rows.([]chat.HistoryRow)[2].SentAt >= recent.Rows.([]chat.HistoryRow)[0].SentAt {
		t.Fatal(older)
	}

	query.Cursor = "99"
	if Handle(ctx, 0, query).Error != "expired" {
		t.Fatal("Принят устаревший курсор")
	}
}

// Недопустимые команды отвергаются до выбора транспорта. Чужой разговор
// и перепутанная граница сообщений не должны заменить открытую переписку.
func TestContracts(t *testing.T) {
	for _, q := range []Query{
		{Kind: "delete"},
		{Kind: "list", Search: strings.Repeat("😀", 129)},
		{Kind: "list", Cursor: strings.Repeat("x", 129)},
		{Kind: "history", ChatID: "../list"},
		{Kind: "history", ChatID: "a", Limit: 41},
		{Kind: "history", ChatID: "a", Limit: -1},
		{Kind: "history", ChatID: "other?window=0"},
	} {
		if q.path() != "" {
			t.Fatal(q)
		}
	}

	limit := Query{Kind: "history", ChatID: "a", Cursor: "older", Limit: 1}
	if limit.path() != "/api/chat/store/chat/a?before=older&limit=1&window=1" {
		t.Fatal(limit.path())
	}
	large := `{"chat":{"id":"a","messages":[{},{}]},"window":{"offset":0,"end":2,"total":2}}`
	if decodeHistory([]byte(large), limit).Error != "invalid" {
		t.Fatal("Порция больше запрошенного диапазона")
	}

	q := Query{Kind: "history", ChatID: "a"}
	for _, data := range []string{
		`{"chat":{"id":"b","messages":[]},"window":{"offset":0,"end":0,"total":0}}`,
		`{"chat":{"id":"a","messages":[]},"window":{"offset":1,"end":1,"total":1}}`,
		`{"chat":{"id":"a","messages":[{}]},"window":{"offset":0,"end":2,"total":2}}`,
		`{"chat":{"id":"a","messages":[]}}`,
	} {
		if decodeHistory([]byte(data), q).Error != "invalid" {
			t.Fatal(data)
		}
	}

	if decodeList([]byte(`{"listProtocol":1,"sessions":[],"archived":[]}`), Query{}).Error != "invalid" {
		t.Fatal("Список без порций не поддерживается")
	}
}
