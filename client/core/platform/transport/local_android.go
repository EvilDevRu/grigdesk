package transport

import (
	"context"
	"io"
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

func Request(context.Context, int, string, string, []byte, string) ([]byte, string) {
	return nil, "unavailable"
}

func RequestWithCodes(ctx context.Context, port int, method, path string, body []byte, mime string,
	_ map[string]string) ([]byte, string) {
	return Request(ctx, port, method, path, body, mime)
}
