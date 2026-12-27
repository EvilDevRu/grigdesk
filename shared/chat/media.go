// Package chat хранит общие для сервера и клиента форматы записей в ответах.
package chat

import (
	_ "embed"
	"encoding/json"
	"path"
	"strings"
)

//go:embed audioFormats.json
var audioCatalog []byte

//go:embed videoFormats.json
var videoCatalog []byte

//go:embed resultFormats.json
var resultCatalog []byte

var audioFormats, videoFormats, resultFormats map[string]string

func init() {
	if err := json.Unmarshal(audioCatalog, &audioFormats); err != nil {
		panic(err)
	}
	if err := json.Unmarshal(videoCatalog, &videoFormats); err != nil {
		panic(err)
	}
	if err := json.Unmarshal(resultCatalog, &resultFormats); err != nil {
		panic(err)
	}
}

// Как и path.extname на сервере, не считаем именем с расширением
// файл вида «.mp4». Регистр букв в допустимом расширении не важен.
func extension(name string) string {
	ext := path.Ext(name)
	if path.Base(name) == ext {
		return ""
	}
	return strings.ToLower(strings.TrimPrefix(ext, "."))
}

// AudioMIME и VideoMIME могут вернуть типы для одного расширения WebM.
// Конкретный вариант выбираем по заголовку при загрузке.
func AudioMIME(name string) string {
	return audioFormats[extension(name)]
}

func VideoMIME(name string) string {
	return videoFormats[extension(name)]
}

// ResultKind называет вид подготовленного файла по расширению. После общего
// каталога сначала проверяем видео, как на сервере: это задаёт и лимит WebM.
func ResultKind(name string) string {
	ext := extension(name)
	if kind := resultFormats[ext]; kind != "" {
		return kind
	}
	if videoFormats[ext] != "" {
		return "video"
	}
	if audioFormats[ext] != "" {
		return "audio"
	}
	return ""
}
