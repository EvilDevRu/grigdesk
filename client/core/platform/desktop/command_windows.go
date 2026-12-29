package desktop

import (
	"os/exec"
	"syscall"
)

// Сервер и операции хранилища работают в фоне Qt.
// Для console subsystem не открываем новое окно при каждом запросе.
func HideConsole(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
}
