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
		{0, `{"module":"catalog","kind":"watch"}`},
		{1, `{"module":"catalog","kind":"list"}`},
		{0, `{"module":"usage","kind":"watch"}`},
		{-1, `{"module":"usage","kind":"watch"}`},
		{70000, `{"module":"usage","kind":"watch"}`},
		{0, `{"module":"usage","kind":"list"}`},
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
