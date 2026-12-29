//go:build linux && !android

package transport

import (
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
)

type keyLocation struct {
	port int
	path string
}

var customKey atomic.Pointer[keyLocation]
var keyPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)

func localAvailability(int) string {
	return ""
}

// SetWindowKeyPath учитывает настройку файла установки без изменения окружения.
// Даже при смене машины переопределение относится только к выбранному порту.
func SetWindowKeyPath(port int, path string, enabled bool) {
	if enabled {
		customKey.Store(&keyLocation{port: port, path: path})
	} else {
		customKey.Store(nil)
	}
}

// Настройки адреса повторяют shared/runtime/windowKeyPath.ts для Linux.
// Явный, но некорректный путь не разрешает искать ключ в другой установке.
func windowPath(port int) string {
	path, ok := os.LookupEnv("GRIGDESK_WINDOW_KEY_PATH")
	if custom := customKey.Load(); !ok && custom != nil && custom.port == port {
		path, ok = custom.path, true
	}
	if ok {
		if !filepath.IsAbs(path) || filepath.Clean(path) != path {
			return ""
		}
		return path
	}

	root, ok := os.LookupEnv("XDG_RUNTIME_DIR")
	if !ok {
		root = "/run/user/" + strconv.Itoa(os.Getuid())
	}
	if !filepath.IsAbs(root) {
		return ""
	}
	return filepath.Join(root, "grigdesk", "window-key-"+strconv.Itoa(port))
}

// Используем открытый дескриптор приватного каталога на всём пути к файлу.
// Проверки владельца, режима, ссылок и размера не зависят от места установки.
func windowKey(port int) string {
	path := windowPath(port)
	if path == "" {
		return ""
	}

	flags := syscall.O_RDONLY | syscall.O_CLOEXEC | syscall.O_NOFOLLOW | syscall.O_NONBLOCK
	dir, err := syscall.Open(filepath.Dir(path), flags|syscall.O_DIRECTORY, 0)
	if err != nil {
		return ""
	}
	defer syscall.Close(dir)

	var st syscall.Stat_t
	if syscall.Fstat(dir, &st) != nil || st.Uid != uint32(os.Getuid()) || st.Mode&07777 != 0700 {
		return ""
	}

	fd, err := syscall.Openat(dir, filepath.Base(path), flags, 0)
	if err != nil {
		return ""
	}
	file := os.NewFile(uintptr(fd), "window-key")
	defer file.Close()
	if syscall.Fstat(fd, &st) != nil || st.Uid != uint32(os.Getuid()) ||
		st.Mode&syscall.S_IFMT != syscall.S_IFREG || st.Mode&07777 != 0600 || st.Nlink != 1 {
		return ""
	}

	data, err := io.ReadAll(io.LimitReader(file, 129))
	key := strings.TrimSpace(string(data))
	if err != nil || len(data) > 128 || !keyPattern.MatchString(key) {
		return ""
	}
	return key
}
