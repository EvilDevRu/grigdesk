//go:build linux && !android

package workspace

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

const sampleGuide = `{"format":1,"version":"0.2.0","locale":"ru","commit":"source",
 "revision":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","articles":[
 {"keywords":["Help"],"routes":["/board"],
 "id":"overview","file":"README.md","title":"Руководство","section":"Начало","markdown":"# Введение"}]}`

// Старая установка может не иметь английского ресурса. Проверяем, что второй
// запрос идёт в ту же сессию и сохраняет действительную локаль ответа.
func TestGuideFallback(t *testing.T) {
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		switch path {
		case "/api/help?locale=en":
			w.WriteHeader(http.StatusNotFound)
			fmt.Fprint(w, `{"error":"help_locale_unavailable"}`)
		case "/api/help":
			fmt.Fprint(w, sampleGuide)
		default:
			t.Error(path)
		}
	})
	page := Guide(context.Background(), port, GuideQuery{Locale: "en"})
	if page.Error != "" || page.Rows.Locale != "ru" || len(page.Rows.Articles) != 1 {
		t.Fatal(page)
	}
}

// Отсутствие API и повреждённый каталог требуют разных подсказок. Серверу
// не передаётся произвольная строка языка, повтор чтения при ошибке не нужен.
func TestGuideValidation(t *testing.T) {
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		switch path {
		case "/api/help?locale=en":
			w.WriteHeader(http.StatusNotFound)
		case "/api/help":
			fmt.Fprint(w, strings.Replace(sampleGuide, "README.md", "../README.md", 1))
		default:
			t.Error(path)
		}
	})
	for locale, expected := range map[string]string{
		"en": "guideUpgrade", "ru": "invalid", "ru&other": "invalid",
	} {
		if page := Guide(context.Background(), port, GuideQuery{Locale: locale}); page.Error != expected {
			t.Fatal(page)
		}
	}
}

// До открытия окна проверяем как сам каталог, так и размер ответа на
// уровне транспорта. Ошибочное содержимое не должно попадать в QML.
func TestGuideMalformed(t *testing.T) {
	for _, test := range []struct {
		name, from, to string
	}{
		{"missing keywords", `"keywords":["Help"],`, ""},
		{"null routes", `["/board"]`, "null"},
		{"invalid route", "/board", "other"},
		{"long keyword", "Help", strings.Repeat("💡", 51)},
		{"invalid build", "0.2.0", "0.2.0-dev.04"},
		{"invalid revision", "aaaaaaaa", "other-id"},
		{"unknown field", `"format":1`, `"format":1,"extra":1`},
		{"trailing data", `}]}`, `}]}{}`},
	} {
		t.Run(test.name, func(t *testing.T) {
			port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
				fmt.Fprint(w, strings.Replace(sampleGuide, test.from, test.to, 1))
			})
			if page := Guide(t.Context(), port, GuideQuery{Locale: "ru"}); page.Error != "invalid" {
				t.Fatalf("error = %q", page.Error)
			}
		})
	}

	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		fmt.Fprint(w, sampleGuide, strings.Repeat(" ", 1<<20))
	})
	if page := Guide(t.Context(), port, GuideQuery{Locale: "ru"}); page.Error != "oversized" {
		t.Fatalf("error = %q", page.Error)
	}
}
