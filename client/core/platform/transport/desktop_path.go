//go:build (linux && !android) || darwin || windows

package transport

import (
	"os"
	"path/filepath"
	"strconv"
)

// На настольных ОС без XDG сервер публикует ключ в том же профиле,
// что и остальные данные. Пустой или относительный путь запрещает чтение.
func desktopWindowPath(port int) string {
	root := os.Getenv("GRIGDESK_HOME")
	if root == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return ""
		}
		root = filepath.Join(home, ".grigdesk")
	}
	if !filepath.IsAbs(root) || filepath.Clean(root) != root {
		return ""
	}
	return filepath.Join(root, "state", "window-auth", "window-key-"+strconv.Itoa(port))
}
