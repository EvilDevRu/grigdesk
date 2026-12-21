package application

import "grigdesk.local/tools/client/core/modules/docker"

type Feed = docker.Feed

// Потоки чтения отделены от произвольных команд и от ввода в терминал.
// Модуль проверяет назначение запроса перед созданием дескриптора.
func Subscribe(port int, data []byte) *Feed {
	return docker.Subscribe(port, data)
}
