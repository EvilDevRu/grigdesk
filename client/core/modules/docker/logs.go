package docker

import (
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

type chunk struct {
	Stream string
	Text   string
}

type line struct {
	At     int64  `json:"at"`
	Level  string `json:"level"`
	Text   string `json:"text"`
	Stream string `json:"stream"`
}

var (
	ansiCodes = regexp.MustCompile(`\x1b\[[0-?]*[ -/]*[@-~]`)
	logLevel  = regexp.MustCompile(`(?i)^\[?(INFO|DEBUG|TRACE|WARN(?:ING)?|ERROR|FATAL)\]?(?:\s+|:\s*|$)`)
)

// Сопоставлять с замером можно только время, пришедшее от Docker. У строки
// без метки нет времени даже при чтении старого хвоста из живого потока.
func parseLine(stream, text string) line {
	item := line{Stream: stream}
	text = strings.TrimSuffix(text, "\r")
	if stamp, rest, ok := strings.Cut(text, " "); ok {
		if at, err := time.Parse(time.RFC3339Nano, stamp); err == nil {
			item.At = at.UnixMilli()
			text = rest
		}
	}
	text = ansiCodes.ReplaceAllString(text, "")
	if level := logLevel.FindStringSubmatch(text); level != nil {
		item.Level = strings.ToUpper(level[1])
		text = text[len(level[0]):]
	}
	item.Text = text
	return item
}

type fragments map[string]string

const (
	maxLine  = 8 << 10
	maxLines = 2000
)

// Кусок TTY может разрезать метку времени или содержать несколько строк.
// Храним отдельный остаток каждого потока. Очень длинную строку показываем
// частями, не разрезая UTF-8 и не приписывая её продолжению время.
func (p fragments) append(chunks []chunk) packet {
	if chunks == nil {
		return packet{Error: "invalid"}
	}
	rows := make([]line, 0, min(len(chunks), maxLines))
	for _, c := range chunks {
		if c.Stream != "stdout" && c.Stream != "stderr" {
			return packet{Error: "invalid"}
		}
		pending := p[c.Stream] + c.Text
		for len(pending) > 0 {
			n := strings.IndexByte(pending[:min(len(pending), maxLine+1)], '\n')
			if n < 0 && len(pending) <= maxLine {
				break
			}
			next := n + 1
			if n < 0 {
				n = maxLine
				for !utf8.RuneStart(pending[n]) {
					n--
				}
				next = n
			}
			rows = append(rows, parseLine(c.Stream, pending[:n]))
			if len(rows) == maxLines*2 {
				rows = slices.Clone(rows[maxLines:])
			}
			pending = pending[next:]
		}
		p[c.Stream] = strings.Clone(pending)
	}
	return packet{Lines: rows[max(0, len(rows)-maxLines):]}
}

// Конец потока публикует и строку без завершающего перевода.
// После этого повторное закрытие не должно вернуть её ещё раз.
func (p fragments) flush() []line {
	var rows []line
	for _, stream := range []string{"stdout", "stderr"} {
		if s := p[stream]; s != "" {
			rows = append(rows, parseLine(stream, s))
		}
	}
	clear(p)
	return rows
}
