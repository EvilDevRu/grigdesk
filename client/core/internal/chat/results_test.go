package chat

import (
	"testing"

	shared "grigdesk.local/tools/shared/chat"
)

// Виды совпадают с порядком серверного каталога на всех расширениях.
// Для WebM наличие аудио MIME не меняет вид и предел скачивания видео.
func TestResultKinds(t *testing.T) {
	cases := map[string][]string{
		"markdown": {"md", "markdown"},
		"text":     {"txt"},
		"pdf":      {"pdf"},
		"docx":     {"docx"},
		"xlsx":     {"xlsx"},
		"csv":      {"csv"},
		"json":     {"json"},
		"zip":      {"zip"},
		"image":    {"png", "jpg", "jpeg", "gif", "webp"},
		"audio": {"wav", "wave", "mp3", "flac", "ogg", "oga", "opus", "aac", "m4a",
			"m4b", "aif", "aiff", "aifc", "amr", "caf", "wma", "weba"},
		"video": {"mp4", "m4v", "mpg4", "mov", "qt", "mkv", "webm", "avi", "divx", "mpg",
			"mpeg", "mpe", "m1v", "m2v", "vob", "ts", "m2ts", "m2t", "mts", "3gp", "3gpp",
			"3g2", "3gpp2", "wmv", "asf", "flv", "f4v", "ogv"},
		"": {"exe", "html"},
	}
	for kind, extensions := range cases {
		for _, ext := range extensions {
			if got := shared.ResultKind("file." + ext); got != kind {
				t.Errorf(".%s: вид %q, ожидался %q", ext, got, kind)
			}
		}
	}
}

// Явные Markdown-ссылки на локальные подготовленные файлы сохраняют пробелы,
// кириллицу, URL-кодирование и угловые скобки. Картинки, внешние ссылки и
// ограждённые блоки кода не становятся карточками; повторы одного пути
// схлопываются.
func TestExtractResults(t *testing.T) {
	text := "Готовый [промпт](</run/Мой файл.md>) и [копия](</run/Мой файл.md>).\n\n" +
		"[PDF](/run/отчёт%202.pdf) · [архив](file:///run/архив.zip) · " +
		"[текст](</run/Промпт (2).txt>)\n\n" +
		"![картинка](/run/pic.png) [сайт](https://example.test/a.md)\n" +
		"[скрипт](javascript:alert(1)) [аудио](/run/звук.wav)\n\n" +
		"```md\n[скрытый](/run/скрытый.md)\n```\n"
	links := extractResults(text)
	if len(links) != 5 {
		t.Fatalf("ссылки %+v", links)
	}
	want := []ResultLink{
		{Path: "/run/Мой файл.md", Label: "промпт", Name: "Мой файл.md", Kind: "markdown"},
		{Path: "/run/отчёт 2.pdf", Label: "PDF", Name: "отчёт 2.pdf", Kind: "pdf"},
		{Path: "/run/архив.zip", Label: "архив", Name: "архив.zip", Kind: "zip"},
		{Path: "/run/Промпт (2).txt", Label: "текст", Name: "Промпт (2).txt", Kind: "text"},
		{Path: "/run/звук.wav", Label: "аудио", Name: "звук.wav", Kind: "audio"},
	}
	for i := range want {
		if links[i] != want[i] {
			t.Errorf("ссылка %d: %+v, ожидалось %+v", i, links[i], want[i])
		}
	}
}

// Результаты принадлежат ответу агента; пользовательская реплика не объявляет
// файлы, а разбор не читает их содержимое.
func TestPublicResults(t *testing.T) {
	m := Message{Role: "assistant", Text: "[файл](/run/a.md)"}
	if row := m.Public(); len(row.Results) != 1 || row.Results[0].Path != "/run/a.md" {
		t.Fatal(row)
	}
	m.Role = "user"
	if row := m.Public(); len(row.Results) != 0 {
		t.Fatal(row)
	}
}

// Ссылка Markdown получает адрес результата только для поддерживаемого
// файла; произвольные пути и внешние адреса внутреннюю схему не получают.
func TestResultPath(t *testing.T) {
	for _, source := range []string{"/run/a.md", "file:///run/a.md", "/run/My%20file.pdf"} {
		if ResultPath(source, "") == "" {
			t.Errorf("ожидался результат для %q", source)
		}
	}
	for _, label := range []string{"app.ts", "video.ts", "player.ts", "app.mts", "video.MTS"} {
		if ResultPath("src/"+label, label) != "" {
			t.Errorf("исходник TypeScript %q получил адрес результата", label)
		}
	}
	for _, ext := range []string{"ts", "MTS"} {
		name := "/run/clip." + ext
		if ResultPath(name, "Смотреть") != name || ResultPath(name, "Download") != name {
			t.Errorf("%s с явной подписью не получил адрес результата", name)
		}
	}
	for _, source := range []string{"https://example.test/a.md", "/run/a.exe", "javascript:alert(1)",
		"/api/chat/attachment/a.wav", ""} {
		if ResultPath(source, "") != "" {
			t.Errorf("неожиданный результат для %q", source)
		}
	}
}

// Чистый разбор адреса без net/url повторяет правила пути URL: схема file и
// sandbox обозначают путь на сервере, authority, opaque-запись, запрос и фрагмент,
// неверное percent-кодирование и двоеточие в первом сегменте — не результат.
func TestMarkdownTargetPure(t *testing.T) {
	for source, expected := range map[string]string{
		"sandbox:/run/a.md":      "/run/a.md",
		"file:///run/a%20b.md":   "/run/a b.md",
		"sandbox:/run/%D0%B0.md": "/run/а.md",
		"./run/a.md":             "run/a.md",
		"run/2024:report.md":     "run/2024:report.md",
	} {
		if got := markdownTarget(source); got != expected {
			t.Errorf("markdownTarget(%q) = %q, ожидалось %q", source, got, expected)
		}
	}
	for _, source := range []string{
		"file://host/run/a.md", "//host/run/a.md", "file:a.md", "sandbox:a.md",
		"/run/100%.pdf", "/run/%zz.pdf", "/run/a.md?x", "/run/a.md#", "/run/a.md?",
		"a b:c.md", "reports:v2/a.md", "https://example.test/a.md", "/run/a%00.md",
		"file:///run/a\\b.md", "/run/%FF.md",
	} {
		if got := markdownTarget(source); got != "" {
			t.Errorf("markdownTarget(%q) = %q, ожидался отказ", source, got)
		}
	}
}
