//go:build linux && !android

package docker

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// Временный сервер проверяет сессионную cookie. Список не запускает
// расчёт слоёв, карточка отбрасывает приватные поля до выдачи в QML.
func TestInventoryAndInspect(t *testing.T) {
	var usageCalls atomic.Int32
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		switch path {
		case "/api/plugins":
			io.WriteString(w, `{"plugins":[{"id":"docker","enabled":true,"system":true,
                "values":{"statsIntervalSeconds":"5","allowExec":false,"allowVolumeRemoval":true,
                "allowImagePruneAll":"true","token":"private"}}]}`)
		case "/api/docker/overview":
			io.WriteString(w, `{"containers":[{"id":"abc123abc123","name":"api","state":"running",
                "image":"atlas:dev","command":"private","compose":{"project":"atlas","service":"api",
                "workingDir":"private"},"ports":[{"published":8080,"target":80,"protocol":"tcp"}]}],
                "images":[],"volumes":[{"name":"data","mountpoint":"private"}],"networks":[]}`)
		case "/api/docker/containers/abc123abc123":
			io.WriteString(w, `{"id":"abc123abc123","command":"private","user":"app","labels":{"a":"private"},
                "env":["private"],"mounts":[{"destination":"/data","source":"private"}],
                "networks":[{"name":"test","ip":"172.18.0.2"}]}`)
		case "/api/docker/usage?force=1":
			usageCalls.Add(1)
			io.WriteString(w, `{"source":"daemon","computedAt":"2026-01-01T10:00:00Z",
                "containers":{},"images":{"dangling":{"count":2,"size":128}},
                "volumes":{},"networks":{},"buildCache":{}}`)
		default:
			t.Error("Неожиданный запрос", path)
			w.WriteHeader(404)
		}
	})
	ctx := context.Background()
	list := Handle(ctx, port, Query{Kind: "list"})
	if list.Error != "" || list.Settings.AllowExec || !list.Settings.AllowVolumeRemoval ||
		list.Settings.AllowImagePruneAll || list.Settings.Interval != 5 {
		t.Fatal(list)
	}
	c := list.Inventory.Containers[0]
	if c.Compose.Service != "api" || c.Ports[0].Published != 8080 {
		t.Fatal(c)
	}
	card := Handle(ctx, port, Query{
		Kind: "inspect",
		ID:   sampleID,
	})
	if card.Error != "" || card.Inspect.User != "app" || card.Inspect.Mounts[0].Destination != "/data" {
		t.Fatal(card)
	}
	data, err := json.Marshal([]Reply{list, card})
	if err != nil || strings.Contains(string(data), "private") || usageCalls.Load() != 0 {
		t.Fatal(string(data), err)
	}
	result := Handle(ctx, port, Query{
		Kind:  "usage",
		Force: true,
	})
	if result.Error != "" || result.Usage.Images.Dangling.Count != 2 || usageCalls.Load() != 1 {
		t.Fatal(result)
	}
}

// Отказы плагина и демона различимы. Ни один код не должен открывать
// демонстрационный каталог при отсутствии реального подключения.
func TestErrors(t *testing.T) {
	for _, tc := range []struct {
		status int
		code   string
		want   string
	}{
		{403, "session_required", "access"},
		{403, "docker_forbidden", "dockerSocket"},
		{403, "volumes_forbidden", "dockerForbidden"},
		{404, "plugin_disabled", "dockerDisabled"},
		{409, "conflict", "dockerConflict"},
		{503, "docker_unavailable", "dockerUnavailable"},
		{504, "docker_timeout", "dockerTimeout"},
		{200, "bad", "invalid"},
	} {
		t.Run(tc.code, func(t *testing.T) {
			port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
				if path == "/api/plugins" {
					io.WriteString(w, `{"plugins":[{"id":"docker","enabled":true,"system":true}]}`)
					return
				}
				w.WriteHeader(tc.status)
				io.WriteString(w, `{"error":"`+tc.code+`","message":"private"}`)
			})
			result := Handle(context.Background(), port, Query{Kind: "list"})
			if result.Error != tc.want || result.Inventory != nil {
				t.Fatal(result)
			}
		})
	}
}

// Сверяем путь, метод, Origin и тело каждой записи. В ответе сохраняется
// частичный отказ, автоматической повторной отправки команды нет.
func TestConfirmedCommands(t *testing.T) {
	var calls atomic.Int32
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Header.Get("Origin") != "http://"+r.Host || r.Header.Get("Content-Type") != "application/json" {
			t.Error("Неверные заголовки", r.Header)
		}
		body, _ := io.ReadAll(r.Body)
		switch r.Method + " " + r.URL.RequestURI() {
		case "POST /api/docker/projects/atlas/restart":
			io.WriteString(w, `{"ok":false,"action":"restart","project":"atlas","results":[
                {"id":"abc123abc123","name":"api","ok":true},
                {"id":"abc123abc000","name":"worker","ok":false,"message":"busy"}]}`)
		case "POST /api/docker/containers/abc123abc123/pause":
			io.WriteString(w, `{"ok":true,"action":"pause"}`)
		case "DELETE /api/docker/containers/abc123abc123",
			"DELETE /api/docker/images/sha256:abc123abc123",
			"DELETE /api/docker/volumes/atlas_data",
			"DELETE /api/docker/networks/abc123abc123":
			io.WriteString(w, `{"ok":true}`)
		case "POST /api/docker/prune":
			var q Query
			if json.Unmarshal(body, &q) != nil || !q.AllImages ||
				!slices.Equal(q.Targets, []string{"images", "buildCache"}) {
				t.Error("Изменились цели уборки", string(body))
			}
			io.WriteString(w, `{"ok":true,"report":{"images":{"freed":123,"removed":1},
                "buildCache":{"removed":0,"freed":0,"error":"busy"}}}`)
			return
		default:
			t.Error("Неизвестный маршрут", r.Method, r.URL)
		}
		if string(body) != "{}" {
			t.Error(string(body))
		}
	})
	run := func(q Query) Reply {
		t.Helper()
		q.Confirmed = true
		result := Handle(context.Background(), port, q)
		if result.Error != "" {
			t.Fatal(q, result)
		}
		return result
	}
	project := run(Query{
		Kind:   "action",
		Target: "projects",
		ID:     "atlas",
		Action: "restart",
	})
	if len(project.Results) != 2 || project.Results[1].Message != "busy" || !project.Results[0].OK {
		t.Fatal(project)
	}
	run(Query{
		Kind:   "action",
		Target: "containers",
		ID:     sampleID,
		Action: "pause",
	})
	for target, id := range map[string]string{
		"containers": sampleID,
		"images":     "sha256:" + sampleID,
		"networks":   sampleID,
		"volumes":    "atlas_data",
	} {
		run(Query{
			Kind:   "remove",
			Target: target,
			ID:     id,
		})
	}
	prune := run(Query{
		Kind:      "prune",
		Targets:   []string{"images", "buildCache"},
		AllImages: true,
	})
	if prune.Report["images"].Freed != 123 || prune.Report["buildCache"].Error != "busy" ||
		calls.Load() != 7 {
		t.Fatal(prune, calls.Load())
	}
}
