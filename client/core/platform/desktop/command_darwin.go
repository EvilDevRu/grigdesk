package desktop

import "os/exec"

// При запуске через exec на macOS отдельное окно терминала не создаётся.
func HideConsole(*exec.Cmd) {}
