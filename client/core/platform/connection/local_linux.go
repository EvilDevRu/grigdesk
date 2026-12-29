//go:build linux && !android

package connection

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/user"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"syscall"

	"grigdesk.local/tools/client/core/platform/transport"
	"grigdesk.local/tools/utilities/ctl/desktop"
)

const unitName = "grigdesk-server.service"

var installationID = regexp.MustCompile(`^[a-f0-9-]{36}$`)

type runtimeConfig struct {
	Version        int
	Kind           string
	Root           string
	Binary         string
	Node           string
	Home           string
	InstallationID string
	CLIPaths       []string

	work    string
	envFile string
	unit    bool
}

// В исходной установке git и install.sh могут создавать файлы с umask 0002.
// Разрешаем такую запись только для одноимённой основной группы владельца.
func privateWrite(info os.FileInfo) bool {
	mode := info.Mode().Perm()
	if mode&0002 != 0 {
		return false
	}
	if mode&0020 == 0 {
		return true
	}

	stat := info.Sys().(*syscall.Stat_t)
	if int(stat.Uid) != os.Getuid() || int(stat.Gid) != os.Getgid() {
		return false
	}
	owner, err := user.Current()
	if err != nil || owner.Gid != strconv.Itoa(int(stat.Gid)) {
		return false
	}
	group, err := user.LookupGroupId(owner.Gid)
	return err == nil && group.Name == owner.Username
}

// Читаем только штатные маркеры пользователя. Ссылка, чужой владелец или
// открытый для общей записи файл не могут задать команду автозапуска.
func marker(path string) ([]byte, error) {
	file, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || int(info.Sys().(*syscall.Stat_t).Uid) != os.Getuid() {
		return nil, os.ErrInvalid
	}
	if info.Mode().Perm()&0022 != 0 && (filepath.Base(path) != unitName || !privateWrite(info)) {
		return nil, os.ErrInvalid
	}
	const limit = 64 << 10
	data, err := io.ReadAll(io.LimitReader(file, limit+1))
	if len(data) > limit {
		return nil, os.ErrInvalid
	}
	return data, err
}

func absolute(path string) bool {
	return filepath.IsAbs(path) && path != "/" && filepath.Clean(path) == path &&
		!strings.ContainsRune(path, 0)
}

// Описание установки имеет фиксированный набор полей для каждой версии.
// Посторонний путь к Node или CLI из другого формата не попадает в окружение.
func (r runtimeConfig) validFields(data []byte) bool {
	keys := map[int][]string{
		1: {"version", "root", "node"},
		2: {"version", "root", "node", "home"},
		3: {"version", "kind", "root", "home"},
		4: {"version", "kind", "binary", "home", "cliPaths"},
		5: {"version", "kind", "root", "installationId", "home", "cliPaths"},
	}[r.Version]
	var fields map[string]json.RawMessage
	if keys == nil || json.Unmarshal(data, &fields) != nil || len(fields) != len(keys) {
		return false
	}
	for _, key := range keys {
		if _, ok := fields[key]; !ok {
			return false
		}
	}
	return r.Version < 4 || r.CLIPaths != nil && !slices.ContainsFunc(r.CLIPaths, func(path string) bool {
		return !absolute(path) || strings.Contains(path, ":")
	})
}

// Версии совпадают с shared/runtime/desktopRuntime.ts. При отсутствии окна
// достаточно регистрации сервера, в том числе при установке только службы.
func (r *runtimeConfig) parse(data []byte) bool {
	if json.Unmarshal(data, r) != nil || !r.validFields(data) {
		return false
	}

	if r.Version == 1 {
		r.Home = os.Getenv("GRIGDESK_HOME")
		if r.Home == "" {
			r.Home = filepath.Join(os.Getenv("HOME"), ".grigdesk")
		}
	}
	if !absolute(r.Home) {
		return false
	}
	switch r.Version {
	case 1, 2:
		r.work = filepath.Join(r.Root, "server")
		return absolute(r.Root) && absolute(r.Node) && filepath.Base(r.Node) == "node"
	case 3:
		r.work = filepath.Join(r.Root, "server")
		return r.Kind == "sea" && absolute(r.Root)
	case 4:
		r.Root = filepath.Dir(filepath.Dir(r.Binary))
		r.work = r.Root
		return r.Kind == "binary" && absolute(r.Binary) && filepath.Base(r.Binary) == "grigdesk-server"
	case 5:
		r.work = r.Root
		return r.Kind == "installed" && absolute(r.Root) && installationID.MatchString(r.InstallationID)
	}
	return false
}

// Без desktop/runtime.json принимаем только описание GrigDesk из install.sh
// или зарегистрированной установки. Команда из текста юнита не исполняется.
func (r *runtimeConfig) service(data []byte) bool {
	var entry string
	for line := range strings.SplitSeq(string(data), "\n") {
		key, value, _ := strings.Cut(line, "=")
		switch key {
		case "WorkingDirectory":
			r.work = strings.Trim(value, `"`)
		case "EnvironmentFile":
			r.envFile = strings.Trim(strings.TrimPrefix(value, "-"), `"`)
		case "ExecStart":
			entry = strings.Trim(value, `"`)
		case "# GrigDesk installationId":
			r.InstallationID = value
		}
	}
	if !absolute(r.work) || !absolute(r.envFile) {
		return false
	}
	r.Home = filepath.Dir(r.envFile)
	r.Root = r.work
	r.unit = true
	if r.InstallationID != "" {
		r.Version = 5
		return installationID.MatchString(r.InstallationID) &&
			entry == filepath.Join(r.Root, "bin", "grigdesk-server")
	}
	return strings.HasSuffix(entry, " "+filepath.Join(r.work, "src", "app.ts")) ||
		entry == filepath.Join(r.work, "grigdesk-server") ||
		entry == filepath.Join(r.work, "bin", "grigdesk-server")
}

func userPath(key, fallback string) string {
	if path := os.Getenv(key); filepath.IsAbs(path) {
		return path
	}
	return filepath.Join(os.Getenv("HOME"), fallback)
}

// Никакого сканирования портов. Сломанная регистрация даёт ошибку запуска,
// а чистая установка клиента сразу переходит к добавлению компьютера.
func detectLocal() installation {
	broken := installation{failure: "installationBroken"}
	receipt, err := desktop.WindowRegistration()
	if err != nil {
		return broken
	}
	if receipt != nil {
		if receipt.Mode == "remote" {
			return installation{}
		}
		local := runtimeConfig{
			Version: 5, Root: receipt.Root, Home: receipt.DataHome, InstallationID: receipt.InstallationID,
		}
		return local.resolve()
	}

	data := userPath("XDG_DATA_HOME", ".local/share")
	config := userPath("XDG_CONFIG_HOME", ".config")
	if !absolute(data) || !absolute(config) {
		return broken
	}

	var runtime runtimeConfig
	desc, err := marker(filepath.Join(data, "grigdesk", "desktop", "runtime.json"))
	unit, unitErr := marker(filepath.Join(config, "systemd", "user", unitName))
	switch {
	case err == nil:
		if !runtime.parse(desc) {
			return broken
		}
		runtime.unit = !errors.Is(unitErr, os.ErrNotExist)
	case !errors.Is(err, os.ErrNotExist):
		return broken
	case errors.Is(unitErr, os.ErrNotExist):
		return installation{}
	case unitErr != nil || !runtime.service(unit):
		return broken
	}
	if runtime.Version == 5 && !desktop.Registered(runtime.Root, runtime.InstallationID, runtime.Home) {
		return broken
	}
	return runtime.resolve()
}

// В зарегистрированной установке папку и порт закрепляет квитанция.
// Для прежнего описания сохраняем приоритет переменных запуска окна.
func (r runtimeConfig) resolve() installation {
	if r.envFile == "" {
		r.envFile = filepath.Join(r.Home, ".env")
		if other := os.Getenv("GRIGDESK_ENV_FILE"); other != "" && r.Version != 5 {
			r.envFile = other
		}
	}
	if !absolute(r.envFile) {
		return installation{failure: "installationBroken"}
	}
	env, err := desktop.Settings(r.envFile)
	if err != nil {
		return installation{failure: "installationBroken"}
	}
	value := env["GRIGDESK_PORT"]
	if other := os.Getenv("GRIGDESK_PORT"); other != "" && r.Version != 5 {
		value = other
	}
	if value == "" {
		value = "8140"
	}
	port, err := strconv.Atoi(value)
	if err != nil || port < 1 || port > 65535 {
		return installation{failure: "installationBroken"}
	}

	key, custom := env["GRIGDESK_WINDOW_KEY_PATH"]
	transport.SetWindowKeyPath(port, key, custom)
	return installation{
		port: port,
		start: func(ctx context.Context) (*Child, string) {
			switch {
			case r.Version == 5:
				if desktop.StartRegistered(ctx, r.Root, r.InstallationID, r.Home, env) {
					return nil, ""
				}
			case r.unit:
				if desktop.StartService(ctx, r.work, port) {
					return nil, ""
				}
			default:
				return r.launch(ctx, env, port)
			}
			return nil, "startFailed"
		},
	}
}
