package workspace

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"

	"grigdesk.local/tools/client/core/platform/api"
	"grigdesk.local/tools/client/core/platform/transport"
)

type GuideQuery struct {
	Locale string `json:"locale"`
}

type guideArticle struct {
	ID       string   `json:"id"`
	File     string   `json:"file"`
	Title    string   `json:"title"`
	Section  string   `json:"section"`
	Keywords []string `json:"keywords"`
	Routes   []string `json:"routes"`
	Markdown string   `json:"markdown"`
}

type guideBundle struct {
	Format   int            `json:"format"`
	Version  string         `json:"version"`
	Commit   string         `json:"commit"`
	Revision string         `json:"revision"`
	Locale   string         `json:"locale"`
	Articles []guideArticle `json:"articles"`
}

var articleID = regexp.MustCompile(`^[a-z][a-z0-9]*(-[a-z0-9]+)*$`)
var articleFile = regexp.MustCompile(`^(README|[a-z][a-z0-9-]*)\.md$`)
var guideRoute = regexp.MustCompile(`^/[a-z0-9/-]*$`)
var guideCommit = regexp.MustCompile(`^([a-f0-9]{40}|source)$`)
var guideRevision = regexp.MustCompile(`^[a-f0-9]{64}$`)
var guideVersion = regexp.MustCompile(`^([0-9]+)\.([0-9]+)\.([0-9]+)(?:-dev\.([0-9]+))?$`)

// У версии выпуска три числа и необязательный номер dev-сборки. Сравнение
// с пределом точного числа в JS совпадает с parseProductVersion на сервере.
func validGuideVersion(version string) bool {
	parts := guideVersion.FindStringSubmatch(version)
	if parts == nil {
		return false
	}

	for _, part := range parts[1:] {
		if part == "" {
			continue
		}
		if _, err := strconv.ParseUint(part, 10, 53); err != nil || len(part) > 1 && part[0] == '0' {
			return false
		}
	}
	return true
}

// В контракте справки и в Qt длина хранится в единицах UTF-16. В частности,
// эмодзи могут занимать две единицы, даже если на экране это один символ.
func guideLength(text string) int {
	size := 0
	for _, r := range text {
		size += utf16.RuneLen(r)
	}
	return size
}

// Списки приходят и у статей без ключевых слов или привязанных экранов.
// Пропущенный список нельзя передавать поиску, ожидающему массив в QML.
func (article guideArticle) valid() bool {
	if !articleID.MatchString(article.ID) || !articleFile.MatchString(article.File) ||
		strings.TrimSpace(article.Title) == "" || guideLength(article.Title) > 200 ||
		strings.TrimSpace(article.Section) == "" || guideLength(article.Section) > 100 ||
		article.Keywords == nil || len(article.Keywords) > 30 ||
		article.Routes == nil || len(article.Routes) > 10 ||
		article.Markdown == "" || guideLength(article.Markdown) > 128000 {
		return false
	}

	for _, word := range article.Keywords {
		if guideLength(word) > 100 {
			return false
		}
	}
	for _, route := range article.Routes {
		if !guideRoute.MatchString(route) {
			return false
		}
	}
	return true
}

// В окне работаем с проверенным списком документов. Имена файлов служат
// только ключами для переходов внутри полученного корпуса, с диска их не читаем.
func (bundle guideBundle) valid(locale string) bool {
	if bundle.Format != 1 || !validGuideVersion(bundle.Version) ||
		!guideCommit.MatchString(bundle.Commit) || !guideRevision.MatchString(bundle.Revision) ||
		len(bundle.Articles) == 0 || len(bundle.Articles) > 128 ||
		(bundle.Locale != locale && bundle.Locale != "ru") {
		return false
	}
	ids := make(map[string]bool)
	files := make(map[string]bool)
	for _, article := range bundle.Articles {
		if ids[article.ID] || files[article.File] || !article.valid() {
			return false
		}
		ids[article.ID] = true
		files[article.File] = true
	}
	return ids["overview"]
}

// Guide читает справку выбранного сервера через общую сессию. Старый сервер
// может явно сообщить об отсутствии перевода или сразу вернуть русские статьи.
// Сбой входа, отмена и повреждение данных не вызывают второго запроса.
func Guide(ctx context.Context, port int, query GuideQuery) api.Page[guideBundle] {
	path := "/api/help"
	if query.Locale == "en" {
		path += "?locale=en"
	} else if query.Locale != "ru" {
		return api.Page[guideBundle]{Error: "invalid"}
	}

	var problem transport.Problem
	raw, failure := transport.Exchange(ctx, port, http.MethodGet, path, nil, transport.Options{
		Problem: &problem,
		Limit:   1 << 20,
	})
	if problem.StatusCode == http.StatusNotFound && problem.Error == "help_locale_unavailable" &&
		query.Locale == "en" && ctx.Err() == nil {
		return Guide(ctx, port, GuideQuery{Locale: "ru"})
	}
	if failure != "" {
		if problem.StatusCode == http.StatusNotFound {
			failure = "guideUpgrade"
		}
		return api.Page[guideBundle]{Error: failure}
	}

	var bundle guideBundle
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if !utf8.Valid(raw) || !json.Valid(raw) || decoder.Decode(&bundle) != nil || !bundle.valid(query.Locale) {
		return api.Page[guideBundle]{Error: "invalid"}
	}
	return api.Page[guideBundle]{Rows: bundle}
}
