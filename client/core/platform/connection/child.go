package connection

import (
	"context"
	"net"
)

// Child принадлежит одному запуску. Порт остаётся прежним при переключении
// машины в окне, а результат Wait публикуется только закрытием done.
type Child struct {
	port    int
	channel net.Conn
	done    chan struct{}
	code    int
	closing bool
}

// Owned возвращает только запущенный окном процесс. Наличие локального
// подключения или доступной службы само по себе не даёт права остановки.
func Owned() *Child {
	shared.Lock()
	defer shared.Unlock()

	if shared.client == nil {
		return nil
	}
	return shared.client.child
}

func (child *Child) Port() int {
	return child.port
}

// Drain закрывает родительский канал один раз. После запроса выхода код 75
// не должен поднять новое поколение. Ждём фактический выход вне блокировки.
func (child *Child) Drain(ctx context.Context) string {
	shared.Lock()
	if shared.client == nil || shared.client.child != child {
		shared.Unlock()
		return "expired"
	}
	if !child.closing {
		child.closing = true
		child.channel.Close()
	}
	shared.Unlock()

	select {
	case <-child.done:
		if child.code != 0 {
			return "exitFailed"
		}
		return ""
	case <-ctx.Done():
		return "exitTimeout"
	}
}
