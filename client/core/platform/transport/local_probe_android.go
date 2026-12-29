//go:build grigdesk_probe

package transport

import "sync/atomic"

var currentService atomic.Pointer[probeService]

type probeService struct {
	port    int
	status  func() int
	readKey func() string
}

// ConfigureProbe вызывается из точки входа Android до создания рабочих потоков.
// Команды клиента не могут подменять службу, её порт или источник ключа.
func ConfigureProbe(port int, status func() int, readKey func() string) {
	currentService.Store(&probeService{port: port, status: status, readKey: readKey})
}

func ProbePort() int {
	if service := currentService.Load(); service != nil {
		return service.port
	}
	return 0
}

// Сначала убеждаемся, что в этом приложении жив именно процесс службы.
// Остановленный процесс и произвольный номер порта не дают права на запрос.
func localAvailability(port int) string {
	service := currentService.Load()
	if service == nil || port <= 0 || port != service.port || service.status == nil {
		return "unavailable"
	}
	switch service.status() {
	case 1:
		return ""
	case 0:
		return "refused"
	default:
		return "unavailable"
	}
}

func windowKey(port int) string {
	service := currentService.Load()
	if service == nil || localAvailability(port) != "" || service.readKey == nil {
		return ""
	}
	return service.readKey()
}
