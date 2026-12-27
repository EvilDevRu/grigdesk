package application

import (
	"encoding/json"

	"grigdesk.local/tools/client/core/catalog"
	"grigdesk.local/tools/client/core/modules/chats"
	"grigdesk.local/tools/client/core/modules/docker"
	"grigdesk.local/tools/client/core/platform/transport"
)

type Feed interface {
	Next() []byte
	Stop()
}

// Потоки чтения отделены от произвольных команд и от ввода в терминал.
// Модуль проверяет назначение запроса перед созданием дескриптора.
func Subscribe(port int, data []byte) Feed {
	var q struct{ Module, Kind string }
	if !transport.Valid(port) || json.Unmarshal(data, &q) != nil {
		return nil
	}
	switch q.Module {
	case "chats":
		if q.Kind == "watch" && port != 0 {
			return chats.Subscribe(port)
		}
	case "catalog":
		if q.Kind == "watch" && port != 0 {
			return catalog.SubscribeUpdates(port)
		}
	case "usage":
		if q.Kind == "watch" && port != 0 {
			return catalog.SubscribeUsage(port)
		}
	case "docker":
		if feed := docker.Subscribe(port, data); feed != nil {
			return feed
		}
	}
	return nil
}
