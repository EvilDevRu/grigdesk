package application

import (
	"context"
	"encoding/json"
	"io/fs"
	"os"
	"path"
	"reflect"
	"sort"
	"strings"
	"testing"

	"grigdesk.local/tools/client/core/platform/api"
)

// Оба каталога встраиваются в одно приложение. Проверка не позволяет потерять
// подпись или именованный аргумент при переходе между языками.
func TestLabels(t *testing.T) {
	var previous []string
	for _, lang := range []string{"ru", "en"} {
		raw, err := os.ReadFile("../../../shared/i18n/assets/locales/" + lang + "/qt.json")
		if err != nil {
			t.Fatal(err)
		}
		var labels map[string]string
		if err := json.Unmarshal(raw, &labels); err != nil {
			t.Fatal(err)
		}

		keys := []string{}
		for key, value := range labels {
			if strings.TrimSpace(value) == "" {
				t.Fatal(key)
			}
			keys = append(keys, key)
		}
		sort.Strings(keys)
		if previous != nil && !reflect.DeepEqual(keys, previous) {
			t.Fatal("Различаются ключи каталогов")
		}
		previous = keys

		for _, item := range client.sections {
			if labels[item.ID] == "" {
				t.Errorf("Нет подписи для раздела %s в %s", item.ID, lang)
			}
		}

		for _, name := range []string{"{current}", "{total}"} {
			if !strings.Contains(labels["found"], name) {
				t.Fatal(name)
			}
		}
	}
}

// Оболочка открывает страницы из поставки. Ошибка в пути новой регистрации
// должна обнаружиться при тестировании Go даже без графического окружения.
func TestViews(t *testing.T) {
	var rows []section
	if err := json.Unmarshal(Sections(), &rows); err != nil || len(rows) == 0 {
		t.Fatal(err)
	}
	for _, row := range rows {
		if row.View == "" {
			continue
		}
		if !fs.ValidPath(row.View) || !strings.HasPrefix(row.View, row.ID+"/") ||
			!strings.HasSuffix(row.View, ".qml") || client.handlers[row.ID] == nil {
			t.Fatal(row)
		}
		if _, err := os.Stat(path.Join("../../ui/modules", row.View)); err != nil {
			t.Fatal(err)
		}
	}
}

// Новый модуль задаёт собственный тип ответа, сохраняя изоляцию штатного реестра.
// Имена служебных команд и уже зарегистрированных разделов остаются занятыми.
func TestRegister(t *testing.T) {
	extra := section{ID: "reports", handle: api.List(func(context.Context, int) api.Page[[]int] {
		return api.Page[[]int]{Rows: []int{42}}
	})}
	list := append([]section{}, client.sections...)
	next := register(append(list, extra))
	ctx := context.Background()
	page := next.handlers["reports"](ctx, 0, []byte(`{"kind":"list"}`)).(api.Page[[]int])
	if len(page.Rows) != 1 || page.Rows[0] != 42 || client.handlers["reports"] != nil {
		t.Fatal(page)
	}
	reserved := []string{
		"settings", "connection", "catalog", "terminal", "tools", "navigation", "usage", "panel", "resources",
		"reports", "",
	}
	for _, id := range reserved {
		t.Run(id, func(t *testing.T) {
			defer func() {
				if recover() == nil {
					t.Error("Принято зарезервированное имя", id)
				}
			}()
			register([]section{extra, {ID: id}})
		})
	}
}

// Примеры проходят тот же диспетчер и сохраняют поля своего модуля.
// Пустая команда или некорректный тип не должны запускать никакой обработчик.
func TestDispatch(t *testing.T) {
	for _, test := range []struct{ raw, want string }{
		{`{"module":"board","kind":"catalog"}`, `"name":"Discript CRM"`},
		{`{"module":"sandboxes","kind":"list"}`, `"task":"12","profile":"atlas"`},
		{`{"module":"resources","kind":"poll"}`, `"ramPercent":61`},
		{`{"module":"resources","kind":"write"}`, `"error":"invalid"`},
		{`{"module":"board","kind":1}`, `"error":"invalid"`},
		{`{"kind":"list"}`, `"error":"invalid"`},
		{`{"module":"board"`, `"error":"invalid"`},
	} {
		if result := Read(Begin(), 0, []byte(test.raw)); !strings.Contains(string(result), test.want) {
			t.Errorf("%s → %s", test.raw, result)
		}
	}
}

// Паника модуля должна завершить только его запрос.
// Следующий запрос по той же границе приложения остаётся рабочим.
func TestDispatchRecoversHandlerPanic(t *testing.T) {
	previous := client
	t.Cleanup(func() {
		client = previous
	})
	extra := section{
		ID: "panic",
		handle: func(context.Context, int, json.RawMessage) any {
			panic("сбой обработчика")
		},
	}
	client = register(append([]section{extra}, previous.sections...))
	defer func() {
		if recover() != nil {
			t.Error("Паника обработчика вышла из Dispatch вместо ответа invalid")
		}
	}()

	if reply := Read(Begin(), 0, []byte(`{"module":"panic"}`)); string(reply) != `{"error":"invalid"}` {
		t.Fatalf("Ожидался ответ invalid, получено %s", reply)
	}
	reply := Read(Begin(), 0, []byte(`{"module":"board","kind":"catalog"}`))
	if !strings.Contains(string(reply), `"rows"`) {
		t.Fatalf("Следующий запрос не выполнен: %s", reply)
	}
}
