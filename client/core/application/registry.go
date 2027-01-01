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
	"grigdesk.local/tools/client/core/modules/docker"
	"grigdesk.local/tools/client/core/modules/editor"
	"grigdesk.local/tools/client/core/modules/github"
	"grigdesk.local/tools/client/core/modules/inbox"
	"grigdesk.local/tools/client/core/modules/pipeline"
	"grigdesk.local/tools/client/core/modules/projects"
	"grigdesk.local/tools/client/core/modules/relay"
	"grigdesk.local/tools/client/core/modules/routes"
	"grigdesk.local/tools/client/core/modules/sandboxes"
	"grigdesk.local/tools/client/core/modules/settings"
	"grigdesk.local/tools/client/core/modules/showcase"
	"grigdesk.local/tools/client/core/modules/sound"
	"grigdesk.local/tools/client/core/modules/ssh"
	"grigdesk.local/tools/client/core/modules/telegram"
	"grigdesk.local/tools/client/core/modules/video"
	"grigdesk.local/tools/client/core/modules/workspace"
	"grigdesk.local/tools/client/core/platform/api"
	"grigdesk.local/tools/client/core/platform/connection"
	"grigdesk.local/tools/client/core/platform/transport"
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
	{ID: "chats", handle: api.BindTimed(chats.Handle, chats.Timeout)},
	{
		ID:     "sandboxes",
		View:   "sandboxes/SandboxesPage.qml",
		handle: api.BindTimed(sandboxes.Handle, sandboxes.Timeout),
	},
	{ID: "editor", View: "editor/EditorPage.qml", handle: api.BindTimed(editor.Handle, editor.Timeout)},
	{
		ID:     "projects",
		View:   "projects/ProjectsPage.qml",
		handle: api.BindTimed(projects.New(demoGit), projects.Timeout),
	},
	{
		ID:     "pipeline",
		View:   "pipeline/PipelinePage.qml",
		handle: api.BindTimed(handlePipeline, pipeline.Timeout),
	},
	{
		ID:     "routes",
		View:   "routes/RoutePage.qml",
		handle: api.BindTimed(routes.New(checkTask, startSample), routes.Timeout),
	},
	{ID: "showcase", Plugin: true, View: "showcase/ShowcasePage.qml",
		handle: api.BindTimed(showcase.Handle, showcase.Timeout)},
	{
		ID:     "sound",
		Plugin: true,
		View:   "sound/SoundPage.qml",
		handle: api.BindTimed(sound.New(chats.CanImportAudio), sound.Timeout),
	},
	{ID: "browser", Dock: true, View: "browser/BrowserPanel.qml", handle: api.Bind(browser.Handle)},
	{ID: "db", Plugin: true, View: "db/DbPanel.qml", handle: api.BindTimed(db.Handle, db.Timeout)},
	{ID: "ssh", Plugin: true, View: "ssh/SshPage.qml", handle: api.BindTimed(ssh.Handle, ssh.Timeout)},
	{
		ID:     "docker",
		Plugin: true,
		View:   "docker/DockerPage.qml",
		handle: api.BindTimed(docker.Handle, docker.Timeout),
	},
	{ID: "inbox", Plugin: true, View: "inbox/InboxPage.qml", handle: api.BindTimed(inbox.Handle, inbox.Timeout)},
	{ID: "github", Plugin: true, View: "github/GitHubPage.qml", handle: api.Bind(github.Handle)},
	{ID: "telegram", Plugin: true, View: "telegram/TelegramPage.qml",
		handle: api.BindTimed(telegram.Handle, telegram.Timeout)},
	{ID: "video", Plugin: true, View: "video/VideoPage.qml", handle: api.BindTimed(video.Handle, video.Timeout)},
})

// Состояния двух разделов в демо живут в разных модулях. На подключённой
// машине удалением и следующим чтением реестра целиком управляет сервер.
func handlePipeline(ctx context.Context, port int, q pipeline.Query) pipeline.Page {
	page := pipeline.Handle(ctx, port, q)
	if port == 0 && page.Notice == "pipeStandRemoved" {
		sandboxes.RemoveSampleStand(q.Task, q.Profile)
	}
	return page
}

// Перед созданием попытки повторно читаем адресную карточку через модуль
// доски. Другая установка трекера с тем же номером не получит запуск.
func checkTask(ctx context.Context, port int, ref routes.Task) string {
	page := board.Handle(ctx, port, board.Query{
		Kind:       "detail",
		Driver:     ref.Driver,
		Source:     ref.Source,
		Generation: ref.Generation,
		ID:         ref.ID,
	})
	if page.Error != "" {
		return page.Error
	}
	if page.Task == nil || page.Task.Title != ref.Title || page.Task.Description != ref.Description ||
		page.Task.GroupID != ref.GroupID || page.Task.Kind == "done" {
		return "routeTaskChanged"
	}
	return ""
}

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
		"desktopExit": api.BindTimed(new(exitSession).handle, exitTimeout),
		"connection":  api.BindTimed(connection.Handle, connection.Timeout),
		"relay":       api.BindTimed(relay.Handle, relay.Timeout),
		"settings":    api.BindTimed(settings.Handle, settings.Timeout),
		"catalog":     api.BindTimed(catalog.Load, catalog.Timeout),
		"usage":       api.BindTimed(catalog.Usage, catalog.UsageTimeout),
		"guide":       api.Bind(workspace.Guide),
		"resources":   api.Bind(workspace.Resources),

		"resetForecast": api.List(catalog.ResetForecast),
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

// Configure связывает хранилище нативного приложения с модулем подключения.
// Команды от страниц не содержат расположения профилей и ключей.
func Configure(dir string, port int, vault func(string) (string, bool)) {
	connection.Configure(dir, port, vault)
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
	if !transport.Valid(port) || json.Unmarshal(raw, &header) != nil {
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

// Снимок демонстрационного запуска получает собственные этапы и переходы.
// Последующее редактирование примера не должно менять уже открытую попытку.
func startSample(task routes.Task, profile string, plan routes.Route) string {
	nodes := make([]pipeline.Node, 0, len(plan.Nodes))
	for _, step := range plan.Nodes {
		nodes = append(nodes, pipeline.Node{
			ID:    step.ID,
			Kind:  step.Kind,
			Scope: step.Scope,
			Key:   step.Key,
			Label: step.Label,
			Point: [2]float64{step.Point[0], step.Point[1]},
		})
	}

	var edges []pipeline.Edge
	for _, edge := range plan.Edges {
		edges = append(edges, pipeline.Edge{
			From:   edge[0],
			To:     edge[1],
			Label:  edge[2],
			Back:   edge[3] == "fail",
			Layout: edge[4],
		})
	}
	item := catalog.Task{
		Profile: profile,
		Route:   plan.Title,
		ID:      task.ID,
		Title:   task.Title,
	}
	return pipeline.StartSample(item, task.Source, nodes, edges)
}
