package preview

import (
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

// Открытие нового макета отзывает ещё не использованный адрес предыдущего.
// При одновременных запросах весь документ должен получить ровно один читатель.
func TestReplaceAndConsume(t *testing.T) {
	first, err := Open("старое содержимое")
	if err != nil {
		t.Fatal(err)
	}
	last, err := Open("новый макет")
	if err != nil {
		t.Fatal(err)
	}
	client := &http.Client{Timeout: 3 * time.Second, Transport: &http.Transport{DisableKeepAlives: true}}
	if res, err := client.Get(first); err == nil {
		res.Body.Close()
		if res.StatusCode == http.StatusOK {
			t.Fatal("Предыдущий макет остался доступен")
		}
	}

	const attempts = 8
	start := make(chan struct{})
	results := make(chan bool, attempts)
	for range attempts {
		go func() {
			<-start
			res, err := client.Get(last)
			if err != nil {
				results <- false
				return
			}
			defer res.Body.Close()
			data, err := io.ReadAll(res.Body)
			opened := res.StatusCode == http.StatusOK
			if opened && (err != nil || !strings.Contains(string(data), "новый макет")) {
				t.Error("Отдан неполный или устаревший документ")
			}
			results <- opened
		}()
	}
	close(start)
	opened := 0
	for range attempts {
		if <-results {
			opened++
		}
	}
	if opened != 1 {
		t.Fatalf("Ссылка сработала %d раз", opened)
	}
}
