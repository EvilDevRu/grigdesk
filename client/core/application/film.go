package application

import (
	"context"
	"os"
	"syscall"
	"time"

	"grigdesk.local/tools/client/core/modules/showcase"
	"grigdesk.local/tools/client/core/platform/transport"
)

// Film пишет в дубликат уже открытого Qt дескриптора. Путь пользователя,
// системная ссылка Android и ключи подключения не пересекают границу C ABI.
func Film(id uint64, port int, project, artifact, kind string, fd int) (reason string) {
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
	duplicate, err := syscall.Dup(fd)
	if err != nil {
		return "incompleteDownload"
	}
	syscall.CloseOnExec(duplicate)
	out := os.NewFile(uintptr(duplicate), "film")
	defer out.Close()
	ctx, cancel := context.WithTimeout(value.(request).ctx, 10*time.Minute)
	defer cancel()
	return showcase.Download(ctx, port, project, artifact, kind, out)
}
