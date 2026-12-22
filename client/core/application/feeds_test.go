package application

import "testing"

// Проверяем маршрутизацию Subscribe. GrigdeskSubscribe возвращает 0 при nil.
// В демо доступен пример журнала Docker, сетевые подписки чата требуют допустимого порта.
func TestFeedRouting(t *testing.T) {
	for _, entry := range []struct {
		port  int
		query string
	}{
		{0, `{"module":"chats","kind":"watch"}`},
		{-1, `{"module":"chats","kind":"watch"}`},
		{70000, `{"module":"chats","kind":"watch"}`},
		{0, `{"module":"chats","kind":"logs"}`},
		{0, `{"module":"docker","kind":"logs","id":"../a"}`},
		{0, `{"module":"other","kind":"watch"}`},
	} {
		if feed := Subscribe(entry.port, []byte(entry.query)); feed != nil {
			feed.Stop()
			t.Fatalf("Открылась подписка для порта %d и запроса %s", entry.port, entry.query)
		}
	}
	demo := Subscribe(0, []byte(`{"module":"docker","kind":"logs","id":"aaaaaaaaaaaa"}`))
	if demo == nil {
		t.Fatal("Не открылась демонстрационная подписка Docker")
	}
	demo.Stop()
}
