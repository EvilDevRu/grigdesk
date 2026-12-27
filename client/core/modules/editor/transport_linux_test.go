//go:build linux && !android

package editor

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// Настоящая сессия живёт в транспорте. В запросах за пределами входа
// не должно быть оконного ключа или иного адреса локального сервера.
func TestEditorHTTP(t *testing.T) {
	testserver.Prepare(t)
	const name = "src/папка +#?&%/w.ts"
	const root = "/work/feature 2"
	const content = "\ufeffстрока\r\n"
	var saved atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-GrigDesk-Api", "0.1")
		if testserver.AuthState(w, r) {
			return
		}
		key := r.Header.Get("X-GrigDesk-Window-Key")
		if r.Method == "POST" && r.URL.Path == "/api/auth/window-session" && key == testserver.Key {
			w.Header().Set("Set-Cookie", "grigdesk_sid=editor; Path=/; HttpOnly; SameSite=Lax; Max-Age=600")
			return
		}
		args := r.URL.Query()
		if key != "" || r.Header.Get("Cookie") != "grigdesk_sid=editor" ||
			args.Get("root") != root || args.Get("repo") != "mobile" || args.Get("path") != name ||
			args.Get("edit") != "1" || r.URL.Path != "/api/code/atlas/file" {
			t.Error("Неверный запрос", r.URL)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if r.Method == "GET" {
			json.NewEncoder(w).Encode(object{
				"content": content, "binary": false, "tooBig": false, "size": len(content),
				"version": hash(content), "extra": "internal",
			})
			return
		}
		if r.Method != "PUT" || r.Header.Get("Content-Type") != "application/json" ||
			r.Header.Get("Origin") != "http://"+r.Host {
			t.Error("Нет явной записи с проверкой источника")
			w.WriteHeader(http.StatusForbidden)
			return
		}
		var body object
		if json.NewDecoder(r.Body).Decode(&body) != nil || body["version"] != hash(content) ||
			body["content"] != "" || len(body) != 2 {
			t.Error("Неверный состав записи", body)
		}
		switch saved.Add(1) {
		case 3:
			w.WriteHeader(http.StatusConflict)
			fmt.Fprint(w, `{"error":"git_busy","message":"internal"}`)
			return
		case 2:
			w.WriteHeader(http.StatusConflict)
			fmt.Fprint(w, `{"error":"editor_stale"}`)
			return
		}
		json.NewEncoder(w).Encode(receipt{OK: true, Version: hash("")})
	}))
	defer server.Close()
	port := server.Listener.Addr().(*net.TCPAddr).Port
	q := sampleQuery("file")
	q.Path = name
	q.Root = root
	initial := Handle(t.Context(), port, q)
	payload, _ := json.Marshal(initial)
	if initial.Error != "" || initial.Data.(document).Content != content ||
		strings.Contains(string(payload), "internal") {
		t.Fatal(initial)
	}
	empty := ""
	q.Kind = "save"
	q.Version = initial.Data.(document).Version
	q.Content = &empty
	if reply := Handle(t.Context(), port, q); reply.Error != "" || reply.Data.(receipt).Version != hash("") {
		t.Fatal(reply)
	}
	if reply := Handle(t.Context(), port, q); reply.Error != "editorChanged" || saved.Load() != 2 {
		t.Fatal("Клиент повторил запись или потерял отказ", reply, saved.Load())
	}
	if reply := Handle(t.Context(), port, q); reply.Error != "editorBusy" || saved.Load() != 3 {
		t.Fatal("Занятая копия не означает смену версии", reply, saved.Load())
	}
}

// Каталог чата продолжает работать при отключённом «Коде». Для старого сервера
// клиент показывает объяснение и не пытается заменить запрос другим действием.
func TestWorktreeCatalogHTTP(t *testing.T) {
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		switch path {
		case "/api/chat/workdir/atlas/worktrees":
			fmt.Fprint(w, `{"worktrees":[
				{"repoKey":"api","branch":"fix","path":"/demo/api-fix"},
				{"repoKey":"mobile","branch":"fix","path":"/demo/mobile-fix"}
			]}`)
		case "/api/code/atlas/worktrees?repo=mobile":
			w.WriteHeader(http.StatusNotFound)
		default:
			t.Error("Неверный запрос", path)
			w.WriteHeader(http.StatusBadRequest)
		}
	})

	result := Handle(t.Context(), port, sampleQuery("chat-worktrees"))
	if result.Error != "" {
		t.Fatal(result)
	}
	rows := result.Data.([]tree)
	if len(rows) != 1 || rows[0].Path != "/demo/mobile-fix" {
		t.Fatal(rows)
	}
	if reply := Handle(t.Context(), port, sampleQuery("worktrees")); reply.Error != "treeUnsupported" {
		t.Fatal(reply)
	}
}

// Общий каталог проекта читается одним HTTP-запросом независимо от числа
// репозиториев. При отказе Git клиент получает понятную причину для повтора.
func TestWorktreeProjectCatalogHTTP(t *testing.T) {
	var reads atomic.Int32
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		switch path {
		case "/api/chat/workdir/atlas/worktrees":
			reads.Add(1)
			fmt.Fprint(w, `{"worktrees":[
				{"repoKey":"api","branch":"fix","path":"/demo/api-fix"},
				{"repoKey":"mobile","branch":"dev","path":"/demo/mobile-dev"}
			]}`)
		default:
			t.Error("Неверный запрос", path)
			w.WriteHeader(http.StatusBadRequest)
		}
	})

	q := sampleQuery("chat-project-worktrees")
	q.Repos = []string{"mobile", "api"}
	result := Handle(t.Context(), port, q)
	rows, ok := result.Data.([]projectTree)
	if result.Error != "" || !ok || len(rows) != 2 || reads.Load() != 1 ||
		rows[0].RepoKey != "api" || rows[1].Path != "/demo/mobile-dev" {
		t.Fatal(result, reads.Load())
	}

	failed := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		w.WriteHeader(http.StatusServiceUnavailable)
		fmt.Fprint(w, `{"error":"workdir_worktrees_unavailable","message":"internal"}`)
	})
	if reply := Handle(t.Context(), failed, q); reply.Error != "treeUnavailable" {
		t.Fatal(reply)
	}
}
