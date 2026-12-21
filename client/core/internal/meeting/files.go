// Package meeting описывает имена производных файлов встречи. И раздел записи,
// и форма задачи используют те же ограничения, что обработчики файлов на сервере.
package meeting

import "regexp"

var (
	frame = regexp.MustCompile(`^[0-9a-f]{16}/p\d{1,2}-\d{5}s\.jpg$`)
	clip  = regexp.MustCompile(`^[0-9a-f]{16}/p\d{1,2}-\d{5}-\d{3}s\.mp4$`)
)

// Frame допускает только имя кадра разбора, без пути к исходнику.
func Frame(name string) bool { return frame.MatchString(name) }

// Clip допускает только имя ограниченного фрагмента записи.
func Clip(name string) bool { return clip.MatchString(name) }
