//go:build linux && !android

package routes

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

const sampleDraft = "11111111-2222-4333-8444-555555555555"

var (
	catalogHash = strings.Repeat("a", 64)
	profileHash = strings.Repeat("b", 64)
)

func testBook() Book {
	return Book{
		Profile:      "test",
		Current:      catalogHash,
		Capabilities: profileHash,
		Source:       Source{Mode: "editor", Revision: 8},
		Draft:        &Draft{ID: sampleDraft, Revision: 3, Source: 8, Base: catalogHash},
		Changes:      []Change{{ID: "fix", Kind: "changed", Transitions: true}},
		Commands:     []Command{{ID: "tests", Label: "Проверка проекта"}},
		Rows:         []Route{sampleRoute("fix", "Исправление", "implement", "verify", "gate_accept")},
	}
}

// Порядок в массиве не заменяет переходы. Нельзя принять ответ,
// в котором ребро относится к чужому узлу или к другой версии.
func TestPlanIdentity(t *testing.T) {
	q := Query{Profile: "test", Draft: sampleDraft}
	if !testBook().matches(q) {
		t.Fatal("Потерян корректный документ")
	}
	cases := map[string]func(*Book){
		"профиль":         func(b *Book) { b.Profile = "another" },
		"другой черновик": func(b *Book) { b.Draft.ID = "other" },
		"ревизия":         func(b *Book) { b.Draft.Revision = 0 },
		"источник":        func(b *Book) { b.Source.Mode = "unknown" },
		"повтор маршрута": func(b *Book) { b.Rows = append(b.Rows, b.Rows[0]) },
		"повтор узла":     func(b *Book) { b.Rows[0].Nodes[1].ID = "implement" },
		"вход":            func(b *Book) { b.Rows[0].Entry = "missing" },
		"роль":            func(b *Book) { b.Rows[0].Nodes[0].Kind = "unknown" },
		"цель":            func(b *Book) { b.Rows[0].Edges[0][1] = "missing" },
		"координаты":      func(b *Book) { b.Rows[0].Nodes[0].Point = nil },
	}
	for name, modify := range cases {
		t.Run(name, func(t *testing.T) {
			b := testBook()
			modify(&b)
			if b.matches(q) {
				t.Fatal("Принята неверная версия документа")
			}
		})
	}
}

// Устаревший ответ не даёт разрешения на публикацию даже тогда,
// когда редактор ещё может показать маршрут и объяснить расхождение.
func TestValidation(t *testing.T) {
	for _, mode := range []string{"ok", "warning", "error", "conflict", "stale", "caps", "same"} {
		t.Run(mode, func(t *testing.T) {
			book := testBook()
			if mode == "stale" {
				book.Draft.Source--
			}
			if mode == "same" {
				book.Changes = nil
			}
			port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
				switch r.Method + " " + r.URL.RequestURI() {
				case "GET /api/routes/test/editor/map?draftId=" + sampleDraft:
					json.NewEncoder(w).Encode(book)
				case "GET /api/routes/test/environment":
					io.WriteString(w, `{"profile":"test","environment":null}`)
				case "POST /api/routes/test/drafts/" + sampleDraft + "/validate":
					if mode == "stale" {
						t.Error("Просроченная основа ушла на проверку")
					}
					report := validation{
						DraftID:          sampleDraft,
						DraftRevision:    3,
						CapabilitiesHash: profileHash,
						Issues:           []Issue{},
					}
					switch mode {
					case "conflict":
						report.DraftRevision++
					case "caps":
						report.CapabilitiesHash = catalogHash
					case "error", "warning":
						report.Issues = []Issue{{Severity: mode, Message: "Проверить переход"}}
					}
					json.NewEncoder(w).Encode(report)
				default:
					t.Errorf("Неожиданный запрос %s", r.URL)
					w.WriteHeader(404)
				}
			})
			q := Query{Kind: "list", Profile: "test", Draft: sampleDraft}
			reply := New(nil, nil)(t.Context(), port, q)
			ready := mode == "ok" || mode == "warning"
			if reply.Error != "" || reply.Book == nil || (reply.Book.Review != nil) != ready {
				t.Fatalf("Неверное разрешение %+v", reply)
			}
			if ready && *reply.Book.Review != book.identity() {
				t.Error("Изменилась проверенная версия")
			}
		})
	}
}

// Новый клиент у старого сервера запрашивает конкретный hash. Команды
// публикации и сведения о несуществующей среде не попадают в ответ.
func TestOlderServer(t *testing.T) {
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		switch path {
		case "/api/routes/test/editor/map":
			w.WriteHeader(http.StatusNotFound)
			io.WriteString(w, `{"error":"Not Found"}`)
		case "/api/routes/test/revisions":
			fmt.Fprintf(w, `{"profile":"test","currentCatalogHash":%q}`, catalogHash)
		case "/api/routes/test/catalog/" + catalogHash:
			fmt.Fprintf(w, `{"catalogHash":%q,"catalog":{"profile":"test","routes":{"fix":%q}}}`,
				catalogHash, profileHash)
		case "/api/routes/test/catalog/" + catalogHash + "/graph?route=fix":
			io.WriteString(w, `{"graph":{"route":"fix","pos":{"a":[1,1],"sandbox":[2,1]},
				"nodes":{"a":["human","Решение",""]},"nodeOrigins":{"a":{"executable":true,"originId":"a"}},
				"edges":[["_start","a","","plain","h"],["_start","sandbox","","plain","v"]],
				"transitions":[]}}`)
		default:
			t.Error(path)
			w.WriteHeader(404)
		}
	})
	reply := New(nil, nil)(t.Context(), port, Query{Kind: "list", Profile: "test"})
	b := reply.Book
	if b == nil || !b.Legacy || b.Review != nil || len(b.Rows) != 1 || b.Rows[0].Entry != "a" ||
		len(b.Rows[0].Nodes) != 1 || b.Rows[0].Nodes[0].Kind != "human" {
		t.Fatalf("Несовместимый ответ %+v", reply)
	}
}

// Если соединение оборвалось после записи, клиент получает ровно одну
// квитанцию по тому же UUID. Повторный POST при чтении квитанции запрещён.
func TestPublicationReceipt(t *testing.T) {
	for _, mode := range []string{"editor", "profile-script"} {
		t.Run(mode, func(t *testing.T) {
			book := testBook()
			book.Source.Mode = mode
			rev := book.identity()
			var posts atomic.Int32
			port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
				path := r.URL.Path
				switch {
				case r.Method == "GET" && strings.HasSuffix(path, "/editor/map"):
					json.NewEncoder(w).Encode(book)
				case r.Method == "POST" && strings.HasSuffix(path, "/validate"):
					fmt.Fprintf(w, `{"draftId":%q,"draftRevision":3,"capabilitiesHash":%q,"issues":[]}`,
						sampleDraft, profileHash)
				case r.Method == "POST" && strings.HasSuffix(path, "/publish"):
					posts.Add(1)
					var payload struct {
						OperationID            string
						ExpectedRevision       int
						ExpectedSourceRevision int
						ExpectedCatalogHash    string
						SourceMode             string
					}
					if json.NewDecoder(r.Body).Decode(&payload) != nil ||
						!uuid.MatchString(payload.OperationID) ||
						payload.ExpectedRevision != 3 || payload.ExpectedSourceRevision != 8 ||
						payload.ExpectedCatalogHash != catalogHash ||
						(payload.SourceMode == "profile-script") != (mode == "profile-script") {
						t.Error("Ошибка привязки публикации")
					}
					io.WriteString(w, `{"state":"committed"}`)
				case r.Method == "GET" && strings.HasPrefix(path, "/api/routes/test/publications/"):
					id := strings.TrimPrefix(path, "/api/routes/test/publications/")
					json.NewEncoder(w).Encode(publication{
						State:           "committed",
						OperationID:     id,
						DraftID:         sampleDraft,
						DraftRevision:   3,
						FromCatalogHash: catalogHash,
						ToCatalogHash:   profileHash,
						SourceRevision:  8,
					})
				default:
					t.Error(path)
					w.WriteHeader(404)
				}
			})
			q := Query{Kind: "publish", Profile: "test", Draft: sampleDraft, Review: &rev}
			handle := New(nil, nil)
			rev.Revision++
			if got := handle(t.Context(), port, q); got.Error != "routeChanged" || posts.Load() != 0 {
				t.Fatalf("Устаревшая ревизия дошла до записи %+v", got)
			}
			rev.Revision--
			first := handle(t.Context(), port, q)
			if first.Error != "routeUnknownSave" || !uuid.MatchString(first.Operation) {
				t.Fatal(first)
			}
			q.Kind = "receipt"
			q.Operation = first.Operation
			if got := handle(t.Context(), port, q); got.Result != "committed" || posts.Load() != 1 {
				t.Fatal(got)
			}
		})
	}
}
