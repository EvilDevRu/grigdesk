package application

import (
	"context"
	"io"
	"time"

	"grigdesk.local/tools/client/core/modules/chats"
	"grigdesk.local/tools/client/core/modules/showcase"
	"grigdesk.local/tools/client/core/modules/sound"
	"grigdesk.local/tools/client/core/platform/transport"
)

// Film пишет в дубликат уже открытого Qt дескриптора. Путь пользователя,
// системная ссылка Android и ключи подключения не пересекают границу C ABI.
func Film(id uint64, port int, project, artifact, kind string, fd int) string {
	return download(id, port, fd, func(ctx context.Context, out io.Writer) string {
		if kind == "wav" && project == "" {
			return sound.Download(ctx, port, artifact, out)
		}
		return showcase.Download(ctx, port, project, artifact, kind, out)
	})
}

// CanImportAudio отличает результат чата от вложений. Одна проверка используется
// при показе действия плеера и при отправке запроса на копирование в студию.
func CanImportAudio(id, name string) bool {
	return chats.CanImportAudio(id, name)
}

func ChatMediaPath(source string) string {
	return chats.MediaPath(source)
}

func ChatResultPath(source, label string) string {
	return chats.ResultPath(source, label)
}

// ChatMedia подчиняется той же отмене, что запись ролика. Имя из Markdown
// остаётся параметром модуля чата и не выбирает файл на устройстве.
func ChatMedia(id uint64, port int, chatID, name string, fd int) string {
	return download(id, port, fd, func(ctx context.Context, out io.Writer) string {
		return chats.DownloadMedia(ctx, port, chatID, name, out)
	})
}

// ChatResult передаёт подготовленный файл результата в открытый окном дескриптор.
// Текстовый документ читается API документов, остальные — потоком маршрута чата.
func ChatResult(id uint64, port int, chatID, name string, fd int) string {
	return download(id, port, fd, func(ctx context.Context, out io.Writer) string {
		return chats.DownloadResult(ctx, port, chatID, name, out)
	})
}

// Дескриптор Qt остаётся у владельца до решения о фиксации файла.
// Даже при отмене или панике закрывается только дубликат ядра Go.
func download(id uint64, port, fd int, write func(context.Context, io.Writer) string) (reason string) {
	value, ok := requests.Load(id)
	if !ok {
		return "expired"
	}
	defer Cancel(id)
	defer func() {
		if recover() != nil {
			reason = "invalid"
		}
	}()
	if !transport.Valid(port) || fd < 0 {
		return "invalid"
	}
	out, err := duplicateFile(fd, "download")
	if err != nil {
		return "incompleteDownload"
	}
	defer out.Close()
	ctx, cancel := context.WithTimeout(value.(request).ctx, 10*time.Minute)
	defer cancel()
	return write(ctx, out)
}
