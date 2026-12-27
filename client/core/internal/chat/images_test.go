package chat

import (
	"encoding/base64"
	"strings"
	"testing"
)

// Один и тот же источник должен дойти до живой хронологии и истории.
// Имя команды и содержимое произвольного вывода путями изображений не считаются.
func TestActionImages(t *testing.T) {
	for _, source := range []string{
		"/repo/снимок 1.PNG", "file:///repo/a.jpeg", "a.jpg", "sub/a.gif",
		"/api/chat/attachment/id-a%20b.webp",
	} {
		read := Step{Kind: "tool", Name: "Read", ID: "r", Sub: source}
		var w Window
		w.Add(read)
		if got := w.Snapshot("run", 0).Actions[0].Image; got != source {
			t.Errorf("Живой шаг: %q вместо %q", got, source)
		}
		if got := (Message{Role: "assistant", Steps: []Step{read}}).Public().Actions[0].Image; got != source {
			t.Errorf("История: %q вместо %q", got, source)
		}
	}

	for _, source := range []string{
		"", "text.md", "pic.svg", "https://example.test/x.jpg", "../x.jpg",
		"/api/other.png", "/api/chat/attachment/a%2Fb.png", "data:image/svg+xml;base64,PHN2Zy8+",
	} {
		if actionImage(Step{Name: "Read", Sub: source}) != "" {
			t.Errorf("Недопустимый источник %q", source)
		}
	}

	var w Window
	w.Add(Step{Kind: "tool", Name: "browser", ID: "s"})
	w.Add(Step{Kind: "tool", Name: "browser", ID: "s", ImagePath: "/shots/screen.png"})
	w.Add(Step{Kind: "tool", Name: "Bash", ID: "b", Title: "cat photo.png", Sub: "photo.png"})
	w.Add(Step{Kind: "res", ID: "b", Text: "photo.png"})
	rows := w.Snapshot("run", 0).Actions
	if len(rows) != 2 || rows[0].Image != "/shots/screen.png" || rows[1].Image != "" {
		t.Fatal(rows)
	}
}

// Проверяем только сигнатуры, включая несовпадение с объявленным MIME.
// Полное декодирование и открытие кадра проверяет сценарий окна activityImage.
func TestInlineActionImages(t *testing.T) {
	for kind, head := range map[string]string{
		"png":  "\x89PNG\r\n\x1a\n",
		"jpeg": "\xff\xd8\xff",
		"gif":  "GIF89a",
		"webp": "RIFF....WEBP",
	} {
		raw := base64.StdEncoding.EncodeToString([]byte(head + strings.Repeat("\x00", 9000)))
		uri := "data:image/" + kind + ";base64," + raw
		var w Window
		w.Add(Step{Kind: "tool", Name: "Read", ID: "r", Sub: uri, Title: raw})
		turn := w.Snapshot("run", 0)
		if turn.Current.Path != "" || turn.Current.Detail != "" || turn.Actions[0].Image != uri {
			t.Errorf("Живой шаг %s потерял данные или показал base64", kind)
		}
		rows := actions([]Step{
			{Kind: "tool", Name: "Read", ID: "g", Title: "photo.png"},
			{Kind: "res", ID: "g", Text: raw},
		}, false)
		if rows[0].Image != uri || inlineImage("data:image/svg+xml;base64,"+raw) != "" ||
			inlineImage(raw+"…") != "" {
			t.Errorf("Ошибка распознавания %s", kind)
		}
	}
}
