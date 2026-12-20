package transport

// Параметры формирует только Go. Передать произвольный заголовок из QML нельзя.
type Options struct {
	MIME       string
	Generation *int64
	Background bool
}
