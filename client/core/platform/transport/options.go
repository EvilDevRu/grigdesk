package transport

// Объявленный API отказ для разделов, где человеку нужен текст проверки.
// Тело ошибки не попадает в общий журнал или в произвольное поле интерфейса.
type Problem struct {
	Error   string
	Message string
}

// Параметры формирует только Go. Передать произвольный заголовок из QML нельзя.
type Options struct {
	MIME       string
	Generation *int64
	Background bool
	// ErrorCodes сопоставляет известные серверные отказы с ключами модуля.
	ErrorCodes map[string]string
	Problem    *Problem

	// Только SessionRequest для разрешённых путей БД и SSH.
	tunnel  string
	session bool
}
