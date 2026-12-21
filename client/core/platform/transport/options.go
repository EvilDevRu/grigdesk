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
	// Некоторые модули различают отказ демона и недоступный сервер по коду 5xx.
	MapServerErrors bool

	// Только SessionRequest для разрешённых путей БД и SSH.
	tunnel  string
	session bool
}
