// Package application связывает независимые модули с оболочкой.
// Локальный реестр определяет порядок разделов, имена экранов и обработчики.
package application

import (
	"context"
	"encoding/json"

	"grigdesk.local/tools/client/core/catalog"
	"grigdesk.local/tools/client/core/internal/navigation"
	"grigdesk.local/tools/client/core/modules/board"
	"grigdesk.local/tools/client/core/modules/browser"
	"grigdesk.local/tools/client/core/modules/chats"
	"grigdesk.local/tools/client/core/modules/db"
	"grigdesk.local/tools/client/core/modules/editor"
	"grigdesk.local/tools/client/core/modules/projects"
	"grigdesk.local/tools/client/core/modules/sandboxes"
	"grigdesk.local/tools/client/core/modules/ssh"
	"grigdesk.local/tools/client/core/modules/workspace"
	"grigdesk.local/tools/client/core/platform/api"
)

type section struct {
	ID     string `json:"id"`
	View   string `json:"view,omitempty"`
	Plugin bool   `json:"plugin,omitempty"`
	Dock   bool   `json:"dock,omitempty"`
	handle api.Handler
}

type registry struct {
	sections []section
	handlers map[string]api.Handler
}

var client = register([]section{
	{ID: "board", View: "board/BoardPage.qml", handle: api.BindTimed(board.Handle, board.Timeout)},
	{ID: "pipeline"},
	{ID: "sandboxes", View: "sandboxes/SandboxesPage.qml", handle: api.List(sandboxes.Load)},
	{ID: "chats", handle: api.BindTimed(chats.Handle, chats.Timeout)},
	{ID: "editor", View: "editor/EditorPage.qml", handle: api.BindTimed(editor.Handle, editor.Timeout)},
	{ID: "routes"},
	{
		ID:     "projects",
		View:   "projects/ProjectsPage.qml",
		handle: api.BindTimed(projects.New(demoGit), projects.Timeout),
	},
	{ID: "browser", Dock: true, View: "browser/BrowserPanel.qml", handle: api.Bind(browser.Handle)},
	{ID: "db", Plugin: true, View: "db/DbPanel.qml", handle: api.BindTimed(db.Handle, db.Timeout)},
	{ID: "ssh", Plugin: true, View: "ssh/SshPage.qml", handle: api.BindTimed(ssh.Handle, ssh.Timeout)},
})

// В автономном окне счётчик проекта должен меняться после правок в редакторе.
// Связываем снимок виртуального Git с каталогом только в точке сборки модулей.
func demoGit(ctx context.Context, id, key, root string) any {
	return editor.Handle(ctx, 0, editor.Query{
		Kind:    "git",
		Project: id,
		Repo:    key,
		Root:    root,
	}).Data
}

// register собирает обработчики до первого запроса. Порядок меню и перечень
// занятых имён приходят из одной таблицы, плагины не выбирают файл QML.
func register(sections []section) registry {
	ids := make([]string, 0, len(sections))
	handlers := map[string]api.Handler{
		"catalog": api.List(catalog.Load),
		"usage":   api.BindTimed(catalog.Usage, catalog.UsageTimeout),
		"panel":   api.Bind(workspace.Panel),
		"navigation": api.List(func(ctx context.Context, port int) api.Page[[]navigation.Item] {
			return workspace.Navigation(ctx, port, ids)
		}),
	}
	for _, item := range sections {
		if _, taken := handlers[item.ID]; taken || item.ID == "" || item.ID == "tools" || item.ID == "terminal" {
			panic("Повтор или недопустимое имя раздела " + item.ID)
		}
		// Встроенная страница инструмента доступна только через разрешённую карточку
		// сервера. Само наличие QML не добавляет инструмент в левое меню.
		if !item.Plugin {
			ids = append(ids, item.ID)
		}
		handlers[item.ID] = item.handle
	}
	return registry{sections: sections, handlers: handlers}
}

// Sections возвращает оболочке только описания встроенных разделов.
// Запрос не читает пользовательские настройки, сервер или данные разделов.
func Sections() []byte {
	data, err := json.Marshal(client.sections)
	if err != nil {
		panic(err)
	}
	return data
}

// dispatch определяет владельца запроса по отдельному полю module.
// Ошибки обработчика возвращаются через C ABI, чтобы сохранить окно и черновики.
func dispatch(ctx context.Context, port int, raw []byte) []byte {
	var header struct{ Module string }
	if port < 0 || port > 65535 || json.Unmarshal(raw, &header) != nil {
		return []byte(`{"error":"invalid"}`)
	}
	handler := client.handlers[header.Module]
	if handler == nil {
		return []byte(`{"error":"invalid"}`)
	}

	value := func() (reply any) {
		defer func() {
			if recover() != nil {
				reply = api.Failure{Error: "invalid"}
			}
		}()
		return handler(ctx, port, raw)
	}()

	result, err := json.Marshal(value)
	if err != nil {
		return []byte(`{"error":"invalid"}`)
	}
	return result
}
