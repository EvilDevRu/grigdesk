package db

import (
	"bytes"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
)

type grid struct {
	Fields    []string    `json:"fields"`
	Rows      [][]*string `json:"rows"`
	Total     *int        `json:"totalRows"`
	Truncated bool        `json:"truncated"`
	Message   string      `json:"message,omitempty"`
	Error     string      `json:"error,omitempty"`
}

// Читаем имена в исходном порядке, отдельно от значений. Числа не проходят
// через double, а произвольный ключ строки не становится свойством QML.
func readCells(row json.RawMessage, fields *[]string, index map[string]int) ([]*string, error) {
	var values []*string
	appendCell := func(name string, raw json.RawMessage) error {
		pos, exists := index[name]
		if !exists {
			pos = len(*fields)
			index[name] = pos
			*fields = append(*fields, name)
		}
		if pos >= 512 {
			return errors.New("слишком много колонок")
		}
		for len(values) <= pos {
			values = append(values, nil)
		}
		value := string(raw)
		if value == "null" {
			return nil
		}
		if len(raw) > 0 && raw[0] == '"' {
			if err := json.Unmarshal(raw, &value); err != nil {
				return err
			}
		}
		values[pos] = &value
		return nil
	}
	if len(row) == 0 || row[0] != '{' {
		err := appendCell("value", row)
		return values, err
	}
	reader := json.NewDecoder(bytes.NewReader(row))
	if _, err := reader.Token(); err != nil {
		return nil, err
	}
	for reader.More() {
		key, err := reader.Token()
		if err != nil {
			return nil, err
		}
		var raw json.RawMessage
		if err := reader.Decode(&raw); err != nil {
			return nil, err
		}
		if err := appendCell(key.(string), raw); err != nil {
			return nil, err
		}
	}
	return values, nil
}

// Предпросмотр, схема и результат консоли проходят один и тот же разбор.
// Неполные строки сохраняют позиции и не сдвигают значения соседних полей.
func (g *grid) UnmarshalJSON(data []byte) error {
	var source struct {
		Rows      []json.RawMessage
		TotalRows *int
		Truncated bool
		Message   string
		Error     string
	}
	if err := json.Unmarshal(data, &source); err != nil {
		return err
	}
	if len(source.Rows) > 10000 {
		return errors.New("слишком много строк")
	}
	*g = grid{
		Total:     source.TotalRows,
		Truncated: source.Truncated,
		Message:   source.Message,
		Error:     source.Error,
	}
	index := map[string]int{}
	for _, row := range source.Rows {
		values, err := readCells(row, &g.Fields, index)
		if err != nil {
			return err
		}
		g.Rows = append(g.Rows, values)
	}
	return nil
}

// Режим отображения приходит из возможностей драйвера. Неизвестный формат
// остаётся обычным результатом схемы, без генерации запросов по его строкам.
func (g grid) objects(browse string) []string {
	var names []string
	switch browse {
	case "tables":
		for _, row := range g.Rows {
			if len(row) == 1 && row[0] != nil && *row[0] != "" {
				names = append(names, *row[0])
			}
		}
	case "keys":
		if len(g.Rows) == 2 && len(g.Rows[1]) == 1 && g.Rows[1][0] != nil {
			if json.Unmarshal([]byte(*g.Rows[1][0]), &names) != nil {
				return nil
			}
		}
	}
	return names
}

var objectName = regexp.MustCompile(`^[\pL\pN_.$:@/-]{1,256}$`)

// Имя таблицы или ключ пришли из недоверенной БД. Генерируем строго один
// запрос известного вида, а нестандартное имя оставляем ручной консоли.
func browseText(kind, mode, name string) string {
	if !objectName.MatchString(name) || strings.HasPrefix(name, "-") {
		return ""
	}
	switch kind + "/" + mode {
	case "tables/data":
		return "SELECT * FROM `" + name + "` LIMIT 100"
	case "tables/structure":
		return "DESCRIBE `" + name + "`"
	case "keys/data":
		return "GET " + name
	case "keys/structure":
		return "TYPE " + name
	}
	return ""
}
