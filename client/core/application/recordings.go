package application

import (
	"encoding/json"
	"os"
	"syscall"

	"grigdesk.local/tools/client/core/modules/video"
	"grigdesk.local/tools/client/core/platform/transport"
)

// UploadRecording работает с копией дескриптора QFile в пределах одного запроса.
// Требуется обычный файл. Выбор записи через системный диалог Android пока не поддержан.
func UploadRecording(id uint64, port, fd int, name string, size int64) []byte {
	value, ok := requests.Load(id)
	if !ok {
		return []byte(`{"error":"expired"}`)
	}
	defer Cancel(id)
	if port == 0 || !transport.Valid(port) {
		return []byte(`{"error":"invalid"}`)
	}

	copyFD, err := syscall.Dup(fd)
	if err != nil {
		return []byte(`{"error":"badFile"}`)
	}
	file := os.NewFile(uintptr(copyFD), name)
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() != size {
		return []byte(`{"error":"badFile"}`)
	}
	page := video.Upload(value.(request).ctx, port, name, file, size)
	data, _ := json.Marshal(page)
	return data
}
