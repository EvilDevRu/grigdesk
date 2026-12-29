//go:build grigdesk_probe

package connection

import (
	"time"

	"grigdesk.local/tools/client/core/platform/transport"
)

// Порт назначает служба пробного APK. При холодном запуске Android может
// продолжать распаковку после создания окна, поэтому даём службе две минуты.
func detectLocal() installation {
	return installation{port: transport.ProbePort(), serviceWait: 2 * time.Minute}
}
