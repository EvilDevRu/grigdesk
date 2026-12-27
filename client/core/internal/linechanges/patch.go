package linechanges

import (
	"strconv"
	"strings"
)

// Маркер серверного сокращения стоит отдельной строкой патча и не является
// ни добавленной, ни удалённой строкой файла.
const cutMarker = "… сокращено …"

// Row — нейтральная строка для показа диффа: вид определяет цвет и знак,
// текст уже без служебного префикса unified patch.
type Row struct {
	Kind string `json:"kind"`
	Text string `json:"text"`
}

// displayLine снимает только перевод строки: отступы и содержимое патча
// остаются буквальными, а последний пустой элемент split не становится строкой.
func displayLine(line string) string {
	line = strings.TrimSuffix(line, "\n")
	return strings.TrimSuffix(line, "\r")
}

// Rows раскладывает пару old/new на общие и изменённые строки через тот же
// LCS, что и редактор. Счётчики считают только добавленные и удалённые строки.
func Rows(before, after string) (rows []Row, added, removed int) {
	old := Lines(before)
	next := Lines(after)
	blocks := Blocks(before, after)
	oldPos, newPos := 0, 0

	for _, block := range blocks {
		oldIndex := max(0, block.OldStart-1)
		newIndex := max(0, block.NewStart-1)
		for oldPos < oldIndex && newPos < newIndex {
			rows = append(rows, Row{Kind: "ctx", Text: displayLine(old[oldPos])})
			oldPos++
			newPos++
		}
		for offset := 0; offset < block.OldCount; offset++ {
			if index := oldIndex + offset; index < len(old) {
				rows = append(rows, Row{Kind: "del", Text: displayLine(old[index])})
			}
		}
		for offset := 0; offset < block.NewCount; offset++ {
			if index := newIndex + offset; index < len(next) {
				rows = append(rows, Row{Kind: "add", Text: displayLine(next[index])})
			}
		}
		oldPos = min(len(old), oldIndex+block.OldCount)
		newPos = min(len(next), newIndex+block.NewCount)
	}
	for oldPos < len(old) && newPos < len(next) {
		rows = append(rows, Row{Kind: "ctx", Text: displayLine(old[oldPos])})
		oldPos++
		newPos++
	}
	for ; oldPos < len(old); oldPos++ {
		rows = append(rows, Row{Kind: "del", Text: displayLine(old[oldPos])})
	}
	for ; newPos < len(next); newPos++ {
		rows = append(rows, Row{Kind: "add", Text: displayLine(next[newPos])})
	}

	return countRows(rows)
}

func countRows(rows []Row) (result []Row, added, removed int) {
	for index := range rows {
		if rows[index].Text == cutMarker {
			rows[index].Kind = "truncated"
			rows[index].Text = ""
			continue
		}
		switch rows[index].Kind {
		case "add":
			added++
		case "del":
			removed++
		}
	}
	return rows, added, removed
}

// header сообщает служебные строки patch, которые не являются содержимым файла.
func header(line string) bool {
	for _, prefix := range []string{
		"diff --git ", "index ", "new file mode ", "deleted file mode ",
		"similarity index ", "rename from ", "rename to ", "--- ", "+++ ",
	} {
		if strings.HasPrefix(line, prefix) {
			return true
		}
	}
	return false
}

// wholeFile показывает созданный или удалённый файл одной стороной, если
// сервер прислал его содержимое без заголовков hunks. Это старый формат
// add/delete до нормализации в unified patch.
func wholeFile(patch, kind string) (rows []Row, added, removed int, truncated bool) {
	side := "add"
	if kind == "delete" {
		side = "del"
	}
	lines := strings.Split(strings.ReplaceAll(patch, "\r\n", "\n"), "\n")
	if strings.HasSuffix(strings.ReplaceAll(patch, "\r\n", "\n"), "\n") {
		lines = lines[:len(lines)-1]
	}
	for _, line := range lines {
		line = strings.TrimSuffix(line, "\r")
		if line == cutMarker {
			rows = append(rows, Row{Kind: "truncated"})
			truncated = true
			continue
		}
		rows = append(rows, Row{Kind: side, Text: line})
		if side == "add" {
			added++
		} else {
			removed++
		}
	}
	return rows, added, removed, truncated
}

// Без явной длины сторона заголовка содержит одну строку.
// Старые записи с неполным заголовком разбираются без счётчика.
func hunkLength(span string) int {
	_, count, hasCount := strings.Cut(span, ",")
	if !hasCount {
		return 1
	}
	length, err := strconv.Atoi(count)
	if err != nil || length < 0 {
		return -1
	}
	return length
}

// Unified разбирает unified patch, не считая заголовки файлов и hunks
// строками изменений. Между отдельными hunks остаётся видимый разделитель,
// а серверный маркер сокращения становится отдельной строкой.
func Unified(patch, kind string) (rows []Row, added, removed int, truncated bool) {
	normalized := strings.ReplaceAll(patch, "\r\n", "\n")
	lines := strings.Split(strings.TrimSuffix(normalized, "\n"), "\n")
	hasHunks := false
	for _, line := range lines {
		if strings.HasPrefix(strings.TrimSuffix(line, "\r"), "@@") {
			hasHunks = true
			break
		}
	}
	if !hasHunks && (kind == "add" || kind == "delete") {
		return wholeFile(patch, kind)
	}
	if strings.Contains(normalized, cutMarker) {
		truncated = true
	}

	inHunk := !hasHunks
	seenHunk := false
	oldLeft, newLeft := -1, -1
	for _, raw := range lines {
		line := strings.TrimSuffix(raw, "\r")
		if strings.HasPrefix(line, "@@") {
			if seenHunk && len(rows) > 0 && rows[len(rows)-1].Kind != "gap" {
				rows = append(rows, Row{Kind: "gap"})
			}
			seenHunk = true
			inHunk = true
			oldLeft, newLeft = -1, -1
			if fields := strings.Fields(line); len(fields) >= 3 &&
				strings.HasPrefix(fields[1], "-") && strings.HasPrefix(fields[2], "+") {
				oldLeft, newLeft = hunkLength(fields[1]), hunkLength(fields[2])
			}
			continue
		}
		// Внутри заявленного диапазона строка «--- » может быть удалением.
		// За его пределами эти заголовки открывают очередной файл.
		if hasHunks && (strings.HasPrefix(line, "diff --git ") ||
			oldLeft <= 0 && newLeft <= 0 && (strings.HasPrefix(line, "--- ") ||
				strings.HasPrefix(line, "+++ "))) {
			inHunk = false
			continue
		}
		if !inHunk {
			continue
		}
		if line == cutMarker {
			rows = append(rows, Row{Kind: "truncated"})
			continue
		}
		if !hasHunks && header(line) {
			continue
		}
		if line == `\ No newline at end of file` {
			continue
		}
		switch {
		case strings.HasPrefix(line, "-"):
			rows = append(rows, Row{Kind: "del", Text: line[1:]})
			removed++
			oldLeft--
		case strings.HasPrefix(line, "+"):
			rows = append(rows, Row{Kind: "add", Text: line[1:]})
			added++
			newLeft--
		case strings.HasPrefix(line, " "):
			rows = append(rows, Row{Kind: "ctx", Text: line[1:]})
			oldLeft--
			newLeft--
		case line == "" && seenHunk && oldLeft != 0 && newLeft != 0:
			rows = append(rows, Row{Kind: "ctx"})
			oldLeft--
			newLeft--
		}
	}
	return rows, added, removed, truncated
}
