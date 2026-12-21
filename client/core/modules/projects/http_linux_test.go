//go:build linux && !android

package projects

import (
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// Несколько меток могут вести к одной папке. Считаем уникальные пути
// внутри каждой копии и не объявляем чистыми папку без Git или отказ чтения.
func TestStatus(t *testing.T) {
	const dir = "/work/вторая копия +#?&"
	keys := []string{"app", "no-git", "clean", "unknown", "folder", "missing", "timeout", "bad"}
	states := []string{"worktree", "git", "git", "git", "dir", "missing", "timeout", "git"}
	repos := make([]ref, len(keys))

	for i, key := range keys {
		repos[i] = ref{key, dir}
	}

	var active, requests atomic.Int32
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "POST" && r.URL.Path == checkPath {
			var input struct{ Repos []map[string]string }

			if json.NewDecoder(r.Body).Decode(&input) != nil || len(input.Repos) != len(keys) {
				t.Error("Неверный список папок")

				return
			}

			rows := []object{}

			for i, entry := range input.Repos {
				if len(entry) != 1 || entry["dir"] != dir {
					t.Error("Ожидался только путь", entry)
				}

				rows = append(rows, object{
					"dir":   dir,
					"state": states[i],
				})
			}

			json.NewEncoder(w).Encode(object{"results": rows})

			return
		}

		requests.Add(1)

		if active.Add(1) > 3 {
			t.Error("Слишком много одновременных запросов Git")
		}
		defer active.Add(-1)
		time.Sleep(8 * time.Millisecond)
		args := r.URL.Query()

		if r.Method != "GET" || r.URL.Path != "/api/code/atlas/git" || args.Get("root") != dir || len(args) != 2 {
			t.Error("Неверный запрос", r.URL)
		}
		switch args.Get("repo") {
		case "app":
			io.WriteString(w, `{"branch":"topic",
                "files":[{"path":"file","status":"M"},{"path":"untracked","status":"U"}],
                "staged":[{"path":"file","status":"M"},{"path":"new","status":"A"}]}`)
		case "no-git":
			w.WriteHeader(404)
		case "unknown":
			io.WriteString(w, `{"branch":"main"}`)
		case "bad":
			io.WriteString(w, `{"branch":"main","files":[{}],"staged":[]}`)
		case "clean":
			io.WriteString(w, `{"branch":"main","files":[],"staged":[]}`)
		default:
			t.Error("Не нужно запрашивать Git для этой папки", r.URL)
		}
	})
	result := New(nil)(t.Context(), port, Query{
		Kind:    "status",
		Project: "atlas",
		Repos:   repos,
	})

	if result.Error != "" || requests.Load() != 5 {
		t.Fatal(result, requests.Load())
	}

	rows := result.Data.([]inspection)

	if rows[0].Fresh != 2 {
		t.Errorf("Новых файлов: получено %d, ожидалось 2", rows[0].Fresh)
	}
	if *rows[0].Files != 3 || rows[0].Branch != "topic" || *rows[2].Files != 0 {
		t.Error(rows)
	}
	for i, row := range rows {
		if row.Key != keys[i] || row.State != states[i] || (i != 0 && i != 2 && row.Files != nil) {
			t.Error("Неверный статус", row)
		}
	}
}

// Проверяем протокол создания и записи поверх профиля с нулевой ревизией.
// Неизвестный ответ после записи не даёт разрешения послать её повторно.
func TestWrite(t *testing.T) {
	var calls atomic.Int32
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Origin") != "http://"+r.Host || r.Header.Get("Content-Type") != "application/json" {
			t.Error("Потерян источник записи")
		}

		var body object

		if json.NewDecoder(r.Body).Decode(&body) != nil {
			t.Error("Неверное тело")
		}

		_, hasID := body["id"]
		_, revision := body["expectedRevision"]
		_, icon := body["icon"]

		switch calls.Add(1) {
		case 1:
			if r.Method != "POST" || r.URL.Path != "/api/projects" || revision || icon || body["id"] != "atlas" {
				t.Error(body)
			}
			w.WriteHeader(409)
			io.WriteString(w, `{"error":"exists"}`)
		case 2:
			if r.Method != "PUT" || r.URL.Path != "/api/projects/atlas" || !revision ||
				body["expectedRevision"] != 0.0 || hasID || !icon || body["icon"] != nil {
				t.Error(body)
			}
			w.WriteHeader(503)
		case 3:
			if r.Method != "DELETE" || len(body) != 1 || body["expectedRevision"] != 2.0 {
				t.Error(body)
			}
			w.WriteHeader(204)
		default:
			t.Error("Повтор записи")
		}
	})

	handle := New(nil)
	ctx := t.Context()
	form := passport{
		Title:       "Atlas",
		Description: ptr(""),
		Tags:        []string{},
		Repos:       []ref{},
	}
	q := Query{
		Kind:     "create",
		Project:  "atlas",
		Passport: &form,
	}

	if result := handle(ctx, port, q); result.Error != "projectExists" {
		t.Fatal(result)
	}

	form.Icon = json.RawMessage("null")
	q.Kind, q.Revision = "save", ptr(0)

	if result := handle(ctx, port, q); result.Error != "projectUnconfirmed" {
		t.Fatal(result)
	}

	q = Query{
		Kind:      "delete",
		Project:   "atlas",
		Revision:  ptr(2),
		Confirmed: true,
	}

	if result := handle(ctx, port, q); result.Error != "" || result.Data != true || calls.Load() != 3 {
		t.Fatal(result, calls.Load())
	}
}

// Пустой и повреждённый ответы не становятся демонстрацией. Незнакомые
// серверные строки не трактуются как ключи подписей выбранного раздела.
func TestInvalidReply(t *testing.T) {
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		switch path {
		case "/api/projects?scope=all":
			io.WriteString(w, `{"projects":[{"id":"atlas","title":"A","repos":[],"tags":[]}]}`)
		case "/api/projects/atlas?scope=all":
			json.NewEncoder(w).Encode(empty("other"))
		case "/api/projects/atlas/dependencies":
			io.WriteString(w, `{"items":[],"archivable":true,"reasons":[]}`)
		case "/api/profiles/atlas/config":
			w.WriteHeader(400)
			io.WriteString(w, `{"error":"projectSaving"}`)
		default:
			t.Error(path)
		}
	})
	handle := New(nil)

	for _, kind := range []string{"list", "detail", "dependencies", "config"} {
		result := handle(t.Context(), port, Query{
			Kind:    kind,
			Project: "atlas",
		})

		if result.Data != nil || !slices.Contains([]string{"invalid", "projectRejected"}, result.Error) {
			t.Errorf("Неожиданный ответ %s: %v", kind, result)
		}
	}
}

// При изменении резервного исполнителя между чтением и сохранением
// не перезаписываем его старым значением, даже если менялся только основной.
func TestRunnerPatch(t *testing.T) {
	var changed atomic.Bool
	var writes atomic.Int32
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "GET" && r.URL.Path == "/api/profiles/atlas/config" {
			rows := `{"profile":"atlas","variables":{"profileSh":[],"dashboard":[]},
                "runners":{"PROJECT_RUNNER_PRIMARY":"codex","PROJECT_RUNNER_FAILOVER":"claude"}}`

			if changed.Load() {
				rows = strings.ReplaceAll(rows, "claude", "other")
			}

			io.WriteString(w, rows)

			return
		}

		writes.Add(1)
		var body struct{ Operations []map[string]string }

		if r.Method != "PATCH" || r.URL.Path != "/api/profiles/atlas/runners" ||
			json.NewDecoder(r.Body).Decode(&body) != nil || len(body.Operations) != 1 {
			t.Error("Ожидалась одна команда для пары")

			return
		}

		op := body.Operations[0]

		if len(op) != 3 || op["kind"] != "runner" || op["primary"] != "other" || op["failover"] != "claude" {
			t.Error(op)
		}

		io.WriteString(w, `{"profile":"atlas","runners":{"PROJECT_RUNNER_PRIMARY":"other"}}`)
	})
	e := edit{
		ID: "runner/",
		From: map[string]*string{
			"PROJECT_RUNNER_PRIMARY":  ptr("codex"),
			"PROJECT_RUNNER_FAILOVER": ptr("claude"),
		},
		To: map[string]string{"PROJECT_RUNNER_PRIMARY": "other"},
	}
	q := Query{
		Kind:      "configure",
		Project:   "atlas",
		Edit:      &e,
		Confirmed: true,
	}
	handle := New(nil)
	changed.Store(true)

	if got := handle(t.Context(), port, q); got.Error != "projectProfileConflict" || writes.Load() != 0 {
		t.Error(got)
	}

	changed.Store(false)

	if got := handle(t.Context(), port, q); got.Error != "" || writes.Load() != 1 {
		t.Error(got)
	}
}

// Сервер подтверждает удаление только пустым ответом 204. При другом
// успешном коде карточка должна остаться в клиенте до явной сверки.
func TestDeleteWithoutReceipt(t *testing.T) {
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "DELETE" {
			t.Error(r.Method)
		}

		w.WriteHeader(http.StatusAccepted)
		io.WriteString(w, "{}")
	})
	query := Query{
		Kind:      "delete",
		Project:   "atlas",
		Revision:  ptr(1),
		Confirmed: true,
	}

	if reply := New(nil)(t.Context(), port, query); reply.Error != "projectUnconfirmed" || reply.Data != nil {
		t.Error(reply)
	}
}

// Нестандартный путь старого профиля мешает командам только в его карточке.
// У другой записи при этом сохраняются обычные проверки паспорта и версии.
func TestLegacyDirectory(t *testing.T) {
	old := empty("legacy")
	old.Repos = []repository{{ref{"web", "relative"}, false}}
	good := empty("next")
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		switch path {
		case "/api/projects?scope=all":
			json.NewEncoder(w).Encode(object{"projects": []project{old, good}})
		case "/api/projects/legacy?scope=all":
			json.NewEncoder(w).Encode(old)
		case "/api/projects/next?scope=all":
			json.NewEncoder(w).Encode(good)
		default:
			t.Error(path)
		}
	})

	if reply := list(t.Context(), port); reply.Error != "" || len(reply.Data.([]project)) != 2 {
		t.Fatal(reply)
	}

	query := Query{
		Kind:    "detail",
		Project: old.ID,
	}

	if reply := document(t.Context(), port, query); reply.Error != "invalid" {
		t.Fatal(reply)
	}

	query.Project = good.ID

	if reply := document(t.Context(), port, query); reply.Error != "" || reply.Data.(project).ID != good.ID {
		t.Fatal(reply)
	}
}
