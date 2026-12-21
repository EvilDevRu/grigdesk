package telegram

import (
	_ "embed"
	"encoding/json"
)

//go:embed demo.json
var demo []byte

// Режим примера использует те же декодеры, что и локальное подключение.
// Запись и обращения к Telegram в этом режиме запрещены.
var example struct {
	ProjectNames map[string]string
	Status       json.RawMessage
	Chats        json.RawMessage
	Topics       json.RawMessage
	Rules        json.RawMessage
	Tracker      json.RawMessage
}

func init() {
	if err := json.Unmarshal(demo, &example); err != nil {
		panic(err)
	}
}
