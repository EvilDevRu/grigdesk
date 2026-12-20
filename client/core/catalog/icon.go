package catalog

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image/png"
	"strings"
)

// ProjectIcon хранит только встроенный PNG из паспорта проекта.
// Сетевые адреса и пути к файлам не должны попадать в Image.source.
type ProjectIcon string

// Ограничения совпадают с shared/runtime/projectIcon.ts. Размеры проверяем
// до распаковки пикселей. Ошибка одной иконки не прерывает загрузку каталога.
func (icon *ProjectIcon) UnmarshalJSON(raw []byte) error {
	*icon = ""
	var value string
	if json.Unmarshal(raw, &value) != nil || len(value) > 32768 {
		return nil
	}

	encoded, ok := strings.CutPrefix(value, "data:image/png;base64,")
	if !ok || strings.ContainsAny(encoded, "\r\n") {
		return nil
	}
	encoding := base64.StdEncoding
	if len(encoded)%4 != 0 {
		encoding = base64.RawStdEncoding
	}
	data, err := encoding.DecodeString(encoded)
	if err != nil {
		return nil
	}

	size, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil || size.Width > 64 || size.Height > 64 {
		return nil
	}
	reader := bytes.NewReader(data)
	if _, err := png.Decode(reader); err == nil && reader.Len() == 0 {
		*icon = ProjectIcon(value)
	}
	return nil
}
