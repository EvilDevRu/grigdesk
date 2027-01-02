package cleanup

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"grigdesk.local/tools/shared/i18n"
	"grigdesk.local/tools/utilities/ctl/internal/service"
)

const previewID = "7f70c42e-711d-4757-9c20-318186f451e5"

// testClient воспроизводит ошибки протокола, которые исправный сервер не отдаёт.
// Обработка настоящих папок проверяется совместно с Fastify в storage-go.test.mts.
func testClient(t *testing.T, handler http.HandlerFunc) (*folderClient, *bytes.Buffer, *bytes.Buffer) {
	t.Helper()
	var output, diagnostics bytes.Buffer
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	client := &folderClient{
		session: service.Session{Origin: server.URL, Cookie: "grigdesk_sid=test-client"},
		lang:    i18n.CLIForEnvironment(map[string]string{"LANG": "en"}),
		term:    service.Terminal{Stdout: &output, Stderr: &diagnostics},
	}
	return client, &output, &diagnostics
}

// topicPage строит одну законченную страницу с номером строки.
// Следующая страница может появиться только после указанного смещения.
func topicPage(id int, next *int) page {
	return page{
		Operation: operation{
			ID: previewID, Scope: "topics", Kind: "preview", Status: "done", Processed: 2,
		},
		Rows: []row{{Path: fmt.Sprintf("entry-%d", id), TopicID: id, Status: "candidate"}},
		Next: next,
	}
}

// TestStoragePages не разрешает применение по началу ответа. В частности
// подмена номера, повтор страницы или ошибка в конце не должны дойти до оценки.
func TestStoragePages(t *testing.T) {
	cases := []string{"complete", "first-only", "cycle", "wrong-id", "duplicate", "error", "foreign"}
	for _, kind := range cases {
		t.Run(kind, func(t *testing.T) {
			var estimates, releases atomic.Int32
			client, output, diagnostics := testClient(t, func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Cookie") != "grigdesk_sid=test-client" {
					t.Error("Нет сессии")
				}
				switch r.URL.Path {
				case foldersAPI + "/previews":
					fmt.Fprintf(w, `{"operationId":"%s"}`, previewID)
				case foldersAPI + "/release":
					releases.Add(1)
				case foldersAPI + "/estimate":
					var choice plan
					if json.NewDecoder(r.Body).Decode(&choice) != nil || fmt.Sprint(choice.IDs) != "[1 2]" ||
						choice.AcceptLoss || choice.Confirmation != "" {
						t.Errorf("Выбор: %+v", choice)
					}
					estimates.Add(1)
					fmt.Fprintf(w, `{"confirmation":"%s","reclaimable":1024}`, strings.Repeat("c", 64))
				case storageAPI + "/operations/" + previewID:
					next := 1
					part := topicPage(1, &next)
					if kind == "first-only" {
						part.Next = nil
					}
					if r.URL.Query().Get("offset") == "1" {
						part = topicPage(2, nil)
						switch kind {
						case "cycle":
							part.Next = &next
						case "duplicate":
							part.Rows[0].TopicID = 1
						case "foreign":
							part.Operation.Scope = "runs"
						case "wrong-id":
							part.Operation.ID = "another"
						case "error":
							http.Error(w, `{"message":"secret","error":"private"}`, 500)
							return
						}
					}
					_ = json.NewEncoder(w).Encode(part)
				default:
					t.Errorf("Лишний вызов %s", r.URL)
					http.Error(w, "secret", 500)
				}
			})
			rules := options{scope: "topics", action: "remove", json: true}
			err := client.review(t.Context(), rules, nil)
			code := outcome(t.Context(), err, client.lang, client.term)
			if kind == "complete" {
				var result report
				if json.Unmarshal(output.Bytes(), &result) != nil || code != 0 || diagnostics.Len() != 0 ||
					result.Selected != 2 || result.WouldDeleteBytes != 1024 || estimates.Load() != 1 {
					t.Fatalf("Ответ: %v, %s, %s", code, output, diagnostics)
				}
			} else if code != 1 || output.Len() != 0 || estimates.Load() != 0 ||
				strings.Contains(diagnostics.String(), "secret") {
				t.Fatalf("Принята неверная страница: %v, %s, %s", code, output, diagnostics)
			}
			if releases.Load() != 1 {
				t.Error("Не освобождён просмотр")
			}
		})
	}
}

// TestStorageInterrupt отключает наблюдателя во время длительного расчёта.
// Клиент освобождает собственный просмотр даже при уже отменённом контексте.
func TestStorageInterrupt(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	var released atomic.Bool
	client, output, diagnostics := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case foldersAPI + "/previews":
			fmt.Fprintf(w, `{"operationId":"%s"}`, previewID)
		case storageAPI + "/operations/" + previewID:
			cancel()
			<-r.Context().Done()
		case foldersAPI + "/release":
			released.Store(true)
		default:
			t.Errorf("Лишний запрос после отмены %s", r.URL)
		}
	})
	err := client.review(ctx, options{scope: "topics", action: "remove"}, nil)
	if outcome(ctx, err, client.lang, client.term) != 130 || !released.Load() ||
		output.Len() != 0 || !strings.Contains(diagnostics.String(), "cancelled") {
		t.Fatalf("Неверная отмена: %v %s %s", err, output, diagnostics)
	}
}

// TestStorageUnknownOutcome проверяет потерю ответа на подтверждение.
// Даже при обрыве связи CLI не повторяет запись и не сообщает об успешном удалении.
func TestStorageUnknownOutcome(t *testing.T) {
	code := strings.Repeat("a", 64)
	var attempts atomic.Int32
	client, output, diagnostics := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case foldersAPI + "/estimate":
			fmt.Fprintf(w, `{"confirmation":"%s","reclaimable":100}`, code)
		case foldersAPI + "/cleanups":
			attempts.Add(1)
			http.Error(w, `{"message":"private response"}`, 500)
		default:
			t.Errorf("Лишний запрос %s", r.URL)
		}
	})
	page := topicPage(1, nil)
	rules := options{scope: "topics", action: "remove", apply: code}
	err := client.reviewSelection(t.Context(), page, rules, page.Rows, nil)
	if outcome(t.Context(), err, client.lang, client.term) != 1 || output.Len() != 0 || attempts.Load() != 1 ||
		!strings.Contains(diagnostics.String(), "may have accepted") ||
		strings.Contains(diagnostics.String(), "private") {
		t.Fatalf("Неизвестный результат: %v %s %s", err, output, diagnostics)
	}
}

// При потере нового фильтра на старом сервере обычный снимок нельзя
// ни показывать как список прерванных, ни принимать к подтверждению.
func TestInterruptedPreview(t *testing.T) {
	rules, err := parse([]string{"--chat-runs", "--interrupted", "--json"})
	if err != nil || rules.request()["interrupted"] != true || rules.request()["action"] != "remove" {
		t.Fatalf("Фильтр не передан: %v", err)
	}
	for _, response := range []string{
		`,"action":"remove"`,
		`,"action":"remove","olderThanMs":3600000`,
		`,"action":"remove","interrupted":true,"olderThanMs":120000`,
		`,"action":"cache","interrupted":true,"olderThanMs":3600000`,
		`,"interrupted":true,"olderThanMs":3600000`,
	} {
		client, _, _ := testClient(t, func(w http.ResponseWriter, r *http.Request) {
			fmt.Fprintf(w, `{"operation":{"id":%q,"kind":"preview","scope":"runs","status":"done"%s},"rows":[]}`,
				previewID, response)
		})
		if _, err := client.read(t.Context(), previewID, "preview", rules); err != invalidReply {
			t.Fatalf("Принята неверная область %q: %v", response, err)
		}
	}
}
