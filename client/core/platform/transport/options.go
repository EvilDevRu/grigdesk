package transport

// Параметры формирует только Go. Передать произвольный заголовок из QML нельзя.
type Options struct {
	MIME       string
	Generation *int64
	Background bool

	// NoContent для удаления регистрации требует явного HTTP 204.
	// Ответ с JSON не подтверждает такую команду даже при коде 200.
	NoContent bool

	// ErrorCodes сопоставляет известные серверные отказы с ключами модуля.
	ErrorCodes map[string]string
}
