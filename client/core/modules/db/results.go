package db

import (
	"bytes"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strconv"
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
func pageText(q Query) string {
	name := q.Text
	if !objectName.MatchString(name) || strings.HasPrefix(name, "-") {
		return ""
	}
	switch q.Browse + "/" + q.Mode {
	case "tables/data":
		return tablePage(q)
	case "tables/structure":
		return "DESCRIBE `" + name + "`"
	case "keys/data":
		return "GET " + name
	case "keys/structure":
		return "TYPE " + name
	}
	return ""
}

// Служебные поля каталога читаются по заголовкам, независимо от порядка
// выдачи драйвера. Неизвестный ответ остаётся доступен как обычная сетка.
func (g *grid) catalog() Reply {
	r := Reply{Result: g}
	name := slices.Index(g.Fields, "name")
	kind := slices.Index(g.Fields, "kind")
	database := slices.Index(g.Fields, "db")
	if name < 0 || kind < 0 {
		return r
	}
	for _, row := range g.Rows {
		if name >= len(row) || kind >= len(row) || row[name] == nil || *row[name] == "" {
			continue
		}
		if database >= 0 && database < len(row) && row[database] != nil {
			r.Database = *row[database]
		}
		r.Objects = append(r.Objects, *row[name])
		if row[kind] != nil && strings.EqualFold(*row[kind], "VIEW") {
			r.Views = append(r.Views, *row[name])
		}
	}
	return r
}

// WHERE вводится человеком и проходит тот же экран подтверждения, что
// ручной SQL. Переход по страницам сохраняет применённое условие.
func tablePage(q Query) string {
	if q.Limit == 0 {
		q.Limit = 100
	}
	condition := strings.TrimSpace(q.Where)
	if q.Limit < 1 || q.Limit > 10000 || q.Offset < 0 || q.Offset > 1_000_000_000 ||
		len(condition) > 16000 || strings.ContainsAny(condition, ";\x00") {
		return ""
	}
	text := "SELECT * FROM `" + q.Text + "`"
	if condition != "" {
		text += " WHERE (" + condition + ")"
	}
	text += " LIMIT " + strconv.Itoa(q.Limit)
	if q.Offset > 0 {
		text += " OFFSET " + strconv.Itoa(q.Offset)
	}
	return text
}
