//go:build linux && !android

package desktop

import (
	"os"
	"path/filepath"
	"syscall"
)

const serverLogLimit = 10 << 20

// OpenServerLog открывает общий журнал на дозапись и вращает его перед запуском.
// Блокировка каталога сериализует ротацию между окнами и не передаётся серверу.
func OpenServerLog(home string, settings map[string]string) (*os.File, error) {
	path, explicit := os.LookupEnv("GRIGDESK_LOG")
	if !explicit {
		path = settings["GRIGDESK_LOG"]
	}
	if path == "" {
		path = filepath.Join(home, "state", "grigdesk-server.log")
	}

	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	lock, err := os.Open(dir)
	if err != nil {
		return nil, err
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
		return nil, err
	}

	const flags = os.O_WRONLY | os.O_CREATE | os.O_APPEND | syscall.O_NOFOLLOW | syscall.O_NONBLOCK
	file, err := os.OpenFile(path, flags, 0600)
	if err != nil {
		return nil, err
	}
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		file.Close()
		return nil, os.ErrInvalid
	}
	if info.Size() <= serverLogLimit {
		return file, nil
	}

	file.Close()
	if err := os.Rename(path, path+".1"); err != nil {
		return nil, err
	}
	return os.OpenFile(path, flags, 0600)
}
