package directory

import (
	"regexp"
	"strings"
)

// BoardTask связывает разговор с внешней карточкой. В отличие от номера
// попытки конвейера этот адрес не даёт прав на рабочую копию задачи.
type BoardTask struct {
	ID         string `json:"id"`
	Source     string `json:"source"`
	Generation *int64 `json:"generation"`
}

var (
	boardID    = regexp.MustCompile(`^[a-z][a-z0-9]*(-[a-z0-9]+)*$`)
	boardScope = regexp.MustCompile(`^[a-f0-9]{64}$`)
	boardTask  = regexp.MustCompile(`^[1-9][0-9]{0,19}$`)
)

// ValidBoard проверяет имя внешнего драйвера. Исторический локальный
// источник не участвует в выборе адреса для новых задач.
func ValidBoard(driver string) bool {
	return len(driver) <= 41 && driver != "own" && driver != "constructor" && driver != "prototype" &&
		boardID.MatchString(driver)
}

// ValidScope проверяет формат отпечатка подключения. Драйвер возвращает
// его отдельно для полки и в составе полного адреса для карточки.
func ValidScope(scope string) bool {
	return boardScope.MatchString(scope)
}

// BoardSource возвращает драйвер только для полного адреса учётной записи.
// Неподтверждённое имя нельзя подставить вместо текущей основной доски.
func BoardSource(source string) string {
	driver, scope, ok := strings.Cut(source, "@")
	if !ok || !ValidBoard(driver) || !ValidScope(scope) {
		return ""
	}
	return driver
}

// Valid проверяет адрес до создания разговора. Сервер дополнительно сверяет
// владельца и поколение включения, показанного в открытой карточке.
func (t BoardTask) Valid() bool {
	return BoardSource(t.Source) != "" && boardTask.MatchString(t.ID) &&
		t.Generation != nil && *t.Generation >= 0
}

// Matches исключает незаметное создание свободного чата старым сервером
// и подмену доски при одинаковых номерах в двух подключениях.
func (t BoardTask) Matches(other *BoardTask) bool {
	return other != nil && other.Valid() && t.Valid() &&
		t.ID == other.ID && t.Source == other.Source && *t.Generation == *other.Generation
}
