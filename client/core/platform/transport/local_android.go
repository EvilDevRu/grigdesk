package transport

import (
	"context"
	"io"

	"golang.org/x/net/websocket"
)

// Доступ к локальному ключу окна есть только у клиента на компьютере.
// Android не пытается войти на произвольный сервер по loopback.
func Get(context.Context, int, string) ([]byte, string) {
	return nil, "unavailable"
}

// OpenEvents недоступен в автономной сборке. Подписчик получает
// обычный отказ подключения без попытки открыть сетевой сокет.
func OpenEvents(context.Context, int) (io.ReadCloser, string) {
	return nil, "unavailable"
}

// Сборка без сети использует только демонстрационные сессии из памяти.
// Даже явный запрос с портом не открывает сетевое соединение.
func SessionRequest(context.Context, int, string, string, []byte, string, string) ([]byte, string) {
	return nil, "unavailable"
}

func Request(context.Context, int, string, string, []byte, string) ([]byte, string) {
	return nil, "unavailable"
}

// В автономном клиенте нет сетевого разрешения. Дополнительные параметры
// запроса доски не должны открывать отдельный путь к локальному серверу.
func Exchange(context.Context, int, string, string, []byte, Options) ([]byte, string) {
	return nil, "unavailable"
}

// Android работает с демонстрационными каналами в памяти.
// Указание порта не открывает сетевое соединение.
func OpenSocket(context.Context, int, string) *websocket.Conn {
	return nil
}
