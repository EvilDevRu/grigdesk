package chats

import (
	"net/url"
	"testing"

	"grigdesk.local/tools/client/core/internal/chat"
)

// Диск относится к серверу беседы даже на клиенте другой платформы.
// Текст шага, картинка вопроса и отдельное изображение Markdown дают один запрос.
func TestWindowsChatImages(t *testing.T) {
	for source, want := range map[string]string{
		`C:\Проект\снимок 1.png`:        "C:/Проект/снимок 1.png",
		"D:/artifacts/тест%20%2520.jpg": "D:/artifacts/тест %20.jpg",
		"file:///E:/image%20one.webp":   "E:/image one.webp",
		"c:/work/preview.gif":           "c:/work/preview.gif",
		`C:\api\preview.png`:            "C:/api/preview.png",
	} {
		expected := "/api/chat/chat1/image?path=" + url.QueryEscape(want)
		if got := imagePath("chat1", source); got != expected {
			t.Errorf("Markdown %q → %q, нужно %q", source, got, expected)
		}

		_, pictures := chat.QuestionPictures("![Фото](<" + source + ">)")
		if len(pictures) != 1 || imagePath("chat1", pictures[0].Path) != expected {
			t.Errorf("Вопрос %q → %+v", source, pictures)
		}
		var window chat.Window
		window.Add(chat.Step{Kind: "tool", Name: "read_image", ID: "s", Sub: source})
		row := window.Snapshot("run", 0).Actions[0]
		if imagePath("chat1", row.Image) != expected {
			t.Errorf("Шаг %q → %q", source, row.Image)
		}
	}
}

// Локальная буква диска не разрешает UNC, схему с хостом или поток NTFS.
// Проверка пути повторяется для уже декодированных сегментов.
func TestWindowsChatImageRejections(t *testing.T) {
	for _, source := range []string{
		`\\host\share\secret.png`, `\\?\C:\img.png`, "C:photo.jpg", "c://host/img.png",
		"C:/dir/../x.png", `C:\dir\..\x.png`, "X:/dir/%2e%2e/x.jpg", "C:/file:other.png",
		"file:///D:/dir/secret%3Astream.png", "D:/a.png?q=1", "D:/a.png#x", "file://host/C:/a.png",
		"c:/%00a.jpg", "https://host/c:/img.jpg", "C:/a.svg", "C:/dir/%5c%5chost/x.png",
		"C:/%2Fhost/img.png", "C:/file:/img.gif", "C:/file:///D:/test.png",
	} {
		if got := imagePath("chat1", source); got != "" {
			t.Errorf("Недопустимый путь %q → %q", source, got)
		}
	}
}
