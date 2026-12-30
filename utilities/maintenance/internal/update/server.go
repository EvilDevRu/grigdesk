package update

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"syscall"
	"time"

	"grigdesk.local/tools/utilities/internal/grigdeskapi"
	"grigdesk.local/tools/utilities/internal/grigdeskapi/localapi"
	"grigdesk.local/tools/utilities/internal/installation"
	"grigdesk.local/tools/utilities/internal/processidentity"
)

type serverOwner struct {
	InstallationID string  `json:"installationId"`
	InstanceID     string  `json:"instanceId"`
	PackageID      string  `json:"packageId"`
	Version        string  `json:"productVersion"`
	PID            int     `json:"pid"`
	Binary         string  `json:"binary"`
	Owner          string  `json:"owner"`
	Process        Process `json:"process"`
}

type serverActivity struct {
	Active int      `json:"active"`
	Queued int      `json:"queued"`
	Tasks  []string `json:"tasks"`
}

func serverOrigin(receipt installation.Receipt) (string, error) {
	path := filepath.Join(receipt.DataHome, ".env")
	data, err := installation.ReadOrdinary(path, 1<<20)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return "", err
	}
	port := localapi.ParseDotenv(string(data))["GRIGDESK_PORT"]
	if port == "" {
		port = "8140"
	}
	number, err := strconv.ParseUint(port, 10, 16)
	if err != nil || number == 0 {
		return "", errors.New("release_server_port_invalid")
	}
	return "http://127.0.0.1:" + strconv.FormatUint(number, 10), nil
}

func serverRequest(ctx context.Context, layout *installation.Layout, method, route string,
	input any, expected int, output any) error {
	receipt := layout.Receipt
	connection, err := localapi.ResolveConnection(map[string]string{"GRIGDESK_HOME": receipt.DataHome}, localapi.ConfigIO{
		GetHome: func() string {
			value, _ := os.UserHomeDir()
			return value
		},
		ReadText: func(file string) (string, error) {
			data, err := installation.ReadOrdinary(file, 1<<20)
			return string(data), err
		},
	})
	if err != nil {
		return errors.New("release_server_token_unreadable")
	}
	origin, err := serverOrigin(receipt)
	if err != nil {
		return err
	}
	headers := http.Header{"X-Grigdesk-Token": {connection.Token}, "Accept": {"application/json"}}
	var body []byte
	if input != nil {
		body, err = json.Marshal(input)
		if err != nil {
			return err
		}
		headers.Set("Content-Type", "application/json")
	}
	bounded, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	response, err := grigdeskapi.Request(bounded, method, origin+route, body, grigdeskapi.Policy{
		Header: headers, ReadLimit: limitedServerResponse,
	})
	if err != nil || response.Truncated {
		return errors.New("release_server_request_failed")
	}
	if response.Status != expected {
		var result struct {
			Error string `json:"error"`
		}
		if response.Status == http.StatusConflict && json.Unmarshal(response.Body, &result) == nil {
			switch result.Error {
			case "release_activity_unknown", "release_drain_busy", "release_task_cleanup_required":
				return errors.New(result.Error)
			}
		}
		return errors.New("release_server_request_failed")
	}
	if output != nil && json.Unmarshal(response.Body, output) != nil {
		return errors.New("release_server_response_invalid")
	}
	return nil
}

func limitedServerResponse(int, http.Header) int64 {
	return 1 << 20
}

// Для проверки доступности не нужны сведения о пользователе.
// Тот же запрос без авторизации используем после выхода владельца.
func serverHealth(ctx context.Context, origin string) error {
	_, err := grigdeskapi.Request(ctx, http.MethodGet, origin+"/api/health", nil,
		grigdeskapi.Policy{ReadLimit: limitedServerResponse})
	return err
}

// После выхода процесса первое соединение может оборваться при закрытии сокета.
// Успех требует явного отказа в подключении. Любой ответ означает занятый порт.
func confirmServerStopped(ctx context.Context, layout *installation.Layout) error {
	origin, err := serverOrigin(layout.Receipt)
	if err != nil {
		return err
	}
	bounded, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer cancel()
	for attempt := 0; attempt < 3; attempt++ {
		if attempt != 0 && !pauseUntil(bounded, 100*time.Millisecond) {
			break
		}
		err := serverHealth(bounded, origin)
		if errors.Is(err, syscall.ECONNREFUSED) {
			return nil
		}
		if err == nil {
			break
		}
	}
	return errors.New("release_server_still_running")
}

func inspectServer(ctx context.Context, layout *installation.Layout, selected *string) (*serverOwner, error) {
	if selected == nil {
		return nil, nil
	}
	origin, err := serverOrigin(layout.Receipt)
	if err != nil {
		return nil, err
	}
	bounded, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer cancel()
	err = serverHealth(bounded, origin)
	if errors.Is(err, syscall.ECONNREFUSED) {
		return nil, nil
	}
	if err != nil {
		return nil, errors.New("release_server_owner_invalid")
	}
	var server serverOwner
	if err := serverRequest(ctx, layout, http.MethodGet, "/api/system/runtime-identity", nil, 200, &server); err != nil {
		return nil, err
	}
	manifest, err := layout.Manifest(*selected, "server")
	binary := filepath.Join(layout.Receipt.Root, *selected, "bin", "grigdesk-server")
	if err != nil || server.InstallationID != layout.Receipt.InstallationID ||
		!uuid.MatchString(server.InstanceID) || server.Version != manifest.Version ||
		server.PackageID != manifest.Artifacts["server"].PackageID || server.Binary != binary {
		return nil, errors.New("release_server_owner_invalid")
	}
	process, err := observeProcess(ctx, server.PID)
	if err != nil || !verifyServerProcess(layout, server, process, binary) {
		return nil, errors.New("release_server_owner_invalid")
	}
	server.Process = process
	return &server, nil
}

func verifyServerProcess(layout *installation.Layout, server serverOwner, process Process, binary string) bool {
	if process.Executable == binary {
		return true
	}
	launcher, err := readServerLauncher(layout)
	if err != nil || launcher.Executable != binary {
		return false
	}
	birth, dead := processidentity.Start(launcher.PID)
	return !dead && birth == launcher.Starttime && processParent(server.PID) == launcher.PID
}

func readServerLauncher(layout *installation.Layout) (Process, error) {
	var marker struct {
		Process
		Legacy         Process `json:"process"`
		Format         int     `json:"format"`
		InstallationID string  `json:"installationId"`
		Kind           string  `json:"kind"`
	}
	data, err := layout.ReadPrivate("update/server-process.json")
	if err != nil || json.Unmarshal(data, &marker) != nil {
		return Process{}, errors.New("release_server_owner_invalid")
	}
	if marker.Format == 1 && marker.InstallationID == layout.Receipt.InstallationID &&
		(marker.Kind == "manual" || marker.Kind == "service") {
		return marker.Process, nil
	}
	if marker.Format == 0 && marker.Legacy.PID > 1 {
		return marker.Legacy, nil
	}
	return Process{}, errors.New("release_server_owner_invalid")
}

func activity(ctx context.Context, layout *installation.Layout) (serverActivity, error) {
	var chats struct {
		Active []json.RawMessage `json:"active"`
		Queued []json.RawMessage `json:"queued"`
	}
	if err := serverRequest(ctx, layout, http.MethodGet, "/api/chat/active", nil, 200, &chats); err != nil ||
		chats.Active == nil || chats.Queued == nil {
		return serverActivity{}, errors.New("release_activity_unknown")
	}
	var tasks struct {
		Tasks []struct {
			ID          json.RawMessage `json:"task"`
			DaemonAlive *bool           `json:"daemonAlive"`
			ReadOnly    bool            `json:"readOnly"`
		} `json:"tasks"`
	}
	if err := serverRequest(ctx, layout, http.MethodGet, "/api/tasks", nil, 200, &tasks); err != nil ||
		tasks.Tasks == nil {
		return serverActivity{}, errors.New("release_activity_unknown")
	}
	state := serverActivity{Active: len(chats.Active), Queued: len(chats.Queued), Tasks: []string{}}
	for _, task := range tasks.Tasks {
		if task.DaemonAlive == nil || !*task.DaemonAlive || task.ReadOnly {
			continue
		}
		var id string
		if json.Unmarshal(task.ID, &id) != nil {
			id = string(task.ID)
		}
		if number, err := strconv.ParseUint(id, 10, 53); err != nil || number == 0 {
			return serverActivity{}, errors.New("release_activity_unknown")
		}
		state.Tasks = append(state.Tasks, id)
	}
	return state, nil
}

func startServer(ctx context.Context, layout *installation.Layout, selected *string, wait bool) error {
	if selected == nil {
		return errors.New("installation_component_missing")
	}
	root := layout.Receipt.Root
	unlock, err := installation.AcquireLock(filepath.Join(root, "update", "server-launch.install-lock"))
	if err != nil {
		return errors.New("release_server_start_busy")
	}
	defer unlock()
	if err := verifyServerRegistration(layout); err != nil {
		return err
	}
	current, err := inspectServer(ctx, layout, selected)
	if err != nil || current != nil {
		return err
	}
	started, err := startPlatformService(ctx, layout)
	if err != nil {
		return err
	}
	if !started {
		name := filepath.Join(root, "update", "maintenance")
		binary, err := layout.Maintenance()
		if err != nil {
			return err
		}
		defer binary.Close()
		log, err := os.OpenFile(filepath.Join(root, "update", "server.log"),
			os.O_APPEND|os.O_WRONLY|os.O_CREATE|syscall.O_NOFOLLOW, 0o600)
		if err != nil {
			return err
		}
		defer log.Close()
		command := exec.Command(name, "launch", "server")
		command.Dir = root
		command.Stdout, command.Stderr = log, log
		command.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
		if err := command.Start(); err != nil {
			return err
		}
		_ = command.Process.Release()
	}
	if !wait {
		return nil
	}
	deadline, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	for {
		owner, err := inspectServer(deadline, layout, selected)
		if err == nil && owner != nil {
			return nil
		}
		if !pauseUntil(deadline, 300*time.Millisecond) {
			return errors.New("release_server_start_timeout")
		}
	}
}

func pauseUntil(ctx context.Context, delay time.Duration) bool {
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

// RegisterServerLaunch закрепляет PID до exec того же процесса в выбранный бинарник.
func RegisterServerLaunch(layout *installation.Layout, executable string) error {
	pid := os.Getpid()
	start, dead := processidentity.Start(pid)
	if dead || start == "" {
		return errors.New("release_server_owner_invalid")
	}
	identity := Process{PID: pid, Starttime: start, Executable: executable}
	var marker any = map[string]any{"process": identity}
	if runtime.GOOS == "darwin" {
		marker = struct {
			Process
			Format         int    `json:"format"`
			InstallationID string `json:"installationId"`
			Kind           string `json:"kind"`
		}{identity, 1, layout.Receipt.InstallationID, "manual"}
	}
	content, err := installation.JSONBytes(marker)
	if err != nil {
		return err
	}
	return installation.ReplaceState(filepath.Join(layout.Receipt.Root, "update", "server-process.json"), content)
}

// StartServer запускает подтверждённую роль текущей установки.
func StartServer(ctx context.Context, layout *installation.Layout, pointer installation.Pointer, wait bool) error {
	if err := startServer(ctx, layout, pointer.Server, wait); err != nil {
		return err
	}
	if wait && layout.Receipt.Mode == "server" {
		return confirmStandaloneServerBoot(ctx, layout, pointer)
	}
	return nil
}

// Первый ручной Start после переключения подтверждает фактически запущенный сервер.
func confirmStandaloneServerBoot(ctx context.Context, layout *installation.Layout, pointer installation.Pointer) error {
	job, _, err := readJob(layout, jobPath)
	if err != nil || job == nil || job.Stage != "applied_not_started" || job.Scope != "server" {
		return err
	}
	unlock, err := installation.AcquireLock(filepath.Join(layout.Receipt.Root, "update", "installation.install-lock"))
	if err != nil {
		return errors.New("release_update_in_progress")
	}
	defer unlock()
	job, manifest, err := readJob(layout, jobPath)
	if err != nil || job == nil || job.Stage != "applied_not_started" || job.Scope != "server" {
		return err
	}
	active, err := layout.Current()
	if err != nil || !equalPointers(active, pointer) || !equalPointers(active, job.Target) || job.Intent == nil {
		return errors.New("release_update_pointer_changed")
	}
	owner, err := inspectServer(ctx, layout, active.Server)
	if err != nil || owner == nil {
		return errors.New("release_server_boot_proof_missing")
	}
	if err := registerServerBoot(layout, job, manifest, owner); err != nil {
		return err
	}
	return saveStage(layout, job, "completed", nil)
}

// StopServer завершает подтверждённого владельца текущей регистрации.
func StopServer(ctx context.Context, layout *installation.Layout, pointer installation.Pointer) error {
	if err := verifyServerRegistration(layout); err != nil {
		return err
	}
	owner, err := inspectServer(ctx, layout, pointer.Server)
	if err != nil || owner == nil {
		return err
	}
	switch owner.Owner {
	case "service":
		if err := stopPlatformService(ctx, layout); err != nil {
			return err
		}
	case "manual", "desktop":
		if err := stopVerifiedManualServer(ctx, layout, owner); err != nil {
			return err
		}
	default:
		return errors.New("release_server_owner_invalid")
	}
	bounded, cancel := context.WithTimeout(ctx, 65*time.Second)
	defer cancel()
	for {
		start, dead := processidentity.Start(owner.PID)
		if dead || start != "" && start != owner.Process.Starttime {
			return confirmServerStopped(bounded, layout)
		}
		if !pauseUntil(bounded, 200*time.Millisecond) {
			return errors.New("release_server_stop_timeout")
		}
	}
}

func stopVerifiedManualServer(ctx context.Context, layout *installation.Layout, owner *serverOwner) error {
	if runtime.GOOS != "darwin" {
		return stopManualProcess(ctx, owner.Process)
	}
	claim, err := acquireFactoryAdmission(ctx, layout, "/api/system/factory-quit-admission", map[string]any{
		"pid": os.Getpid(), "installationId": layout.Receipt.InstallationID,
		"instanceId": owner.InstanceID, "purpose": "server-stop",
	})
	if err != nil {
		return err
	}
	dispatched := false
	defer func() {
		if !dispatched {
			_ = claim.action(context.Background(), "release")
		}
	}()
	now, err := activity(ctx, layout)
	if err != nil {
		return err
	}
	if err := stopPipelines(ctx, layout, now.Tasks); err != nil {
		return err
	}
	if err := claim.action(ctx, "confirm"); err != nil {
		return err
	}
	if err := stopManualProcess(ctx, owner.Process); err != nil {
		return err
	}
	dispatched = true
	return nil
}

// ServerStatus показывает только подтверждённую инкарнацию службы текущего корня.
func ServerStatus(ctx context.Context, layout *installation.Layout, pointer installation.Pointer) (any, error) {
	owner, err := inspectServer(ctx, layout, pointer.Server)
	if err != nil {
		return nil, err
	}
	if owner == nil {
		return map[string]any{"state": "stopped", "kind": "stopped", "running": false, "instance": nil,
			"instanceId": nil, "process": nil}, nil
	}
	status := map[string]any{"state": "ready", "kind": owner.Owner, "running": true, "instance": owner,
		"instanceId": owner.InstanceID, "process": owner.Process}
	if launcher, err := readServerLauncher(layout); err == nil && launcher.Executable == owner.Binary {
		if current, err := observeProcess(ctx, launcher.PID); err == nil && current == launcher {
			status["launcher"] = current
		}
	}
	return status, nil
}

func verifyServerRegistration(layout *installation.Layout) error {
	if runtime.GOOS != "darwin" || layout.Receipt.Mode == "remote" {
		return nil
	}
	const invalid = "release_foreign_service"
	var record struct {
		Format         int    `json:"format"`
		UID            int    `json:"uid"`
		InstallationID string `json:"installationId"`
		Label          string `json:"label"`
		Plist          string `json:"plist"`
		SHA            string `json:"sha256"`
	}
	data, err := layout.ReadPrivate("service.json")
	label := "com.grigdesk.server." + layout.Receipt.InstallationID
	if err != nil || !closed(data, &record, "format", "uid", "installationId", "label", "plist", "sha256") ||
		record.Format != 1 || record.UID != layout.Receipt.UID || record.InstallationID != layout.Receipt.InstallationID ||
		record.Label != label || !filepath.IsAbs(record.Plist) || filepath.Base(record.Plist) != label+".plist" ||
		!sha.MatchString(record.SHA) || installation.CheckParents(filepath.Dir(record.Plist)) != nil {
		return errors.New(invalid)
	}
	file, err := installation.ProveFile(record.Plist)
	if err != nil || file.Size > 64<<10 || file.Mode != 0600 || file.SHA256 != record.SHA {
		return errors.New(invalid)
	}
	return nil
}

// ServerLogs выбирает журнал проверенной пользовательской службы или файл этой установки.
func ServerLogs(ctx context.Context, layout *installation.Layout, pointer installation.Pointer,
	lines int, follow bool, stdout io.Writer) error {
	if pointer.Server == nil {
		return errors.New("installation_component_missing")
	}
	if _, err := layout.Manifest(*pointer.Server, "server"); err != nil {
		return err
	}
	command, err := serverJournal(ctx, layout, strconv.Itoa(lines), follow)
	if err != nil {
		return err
	}
	if command == nil {
		name := filepath.Join(layout.Receipt.Root, "update", "server.log")
		if err := installation.CheckParents(filepath.Dir(name)); err != nil {
			return err
		}
		file, err := os.OpenFile(name, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
		if err != nil {
			return err
		}
		defer file.Close()
		info, err := file.Stat()
		if err != nil || !info.Mode().IsRegular() {
			return errors.New("release_server_log_invalid")
		}
		args := []string{"-n", strconv.Itoa(lines)}
		if follow {
			args = append(args, "-f")
		}
		command = exec.CommandContext(ctx, "/usr/bin/tail", args...)
		command.Stdin = file
	}
	command.Stdout, command.Stderr = stdout, os.Stderr
	return command.Run()
}
