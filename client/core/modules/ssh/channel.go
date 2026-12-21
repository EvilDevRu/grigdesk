package ssh

import "grigdesk.local/tools/client/core/platform/terminal"

// Подписка нужна даже молчащей сессии, чтобы сразу отразить отзыв доступа.
// Произвольный адрес подключения через идентификатор передать нельзя.
func NewChannel(port int, id string) *terminal.Channel {
	if !validID.MatchString(id) {
		return nil
	}
	return terminal.NewChannel(port, sessions+"/"+id+"/terminal", "ssh-sessions", func() terminal.Stream {
		return sample.attach(id)
	})
}
