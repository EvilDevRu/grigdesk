package transport

// Объявленный API отказ для разделов, где человеку нужен текст проверки.
// Тело ошибки не попадает в общий журнал или в произвольное поле интерфейса.
type Problem struct {
	StatusCode int `json:"-"`
	Error      string
	Message    string
	SHA256     string
}

// Параметры формирует только Go. Передать произвольный заголовок из QML нельзя.
type Options struct {
	MIME       string
	Accept     string
	Generation *int64
	Background bool

	// NoContent для удаления регистрации требует явного HTTP 204.
	// Ответ с JSON не подтверждает такую команду даже при коде 200.
	NoContent bool

	// ErrorCodes сопоставляет известные серверные отказы с ключами модуля.
	ErrorCodes map[string]string
	Problem    *Problem

	// Некоторые модули различают отказ демона и недоступный сервер по коду 5xx.
	MapServerErrors bool

	// У растровых изображений собственный предел и проверка сигнатуры.
	raster bool

	// Limit расширяет предел JSON-ответа для документов и превью результатов.
	// Другие модули оставляют ноль и получают общий предел 8 МиБ.
	Limit int64

	// Только SessionRequest для разрешённых путей БД и SSH.
	tunnel  string
	session bool
}
