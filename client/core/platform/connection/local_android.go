//go:build !grigdesk_probe

package connection

// На Android нет системной установки сервера. При первом запуске
// открываем прямую привязку, затем возвращаемся на выбранный компьютер.
func detectLocal() installation {
	return installation{}
}
