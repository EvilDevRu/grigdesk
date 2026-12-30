//go:build linux && !android

package desktop

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"syscall"
	"time"

	"grigdesk.local/tools/utilities/internal/installation"
	"grigdesk.local/tools/utilities/internal/processidentity"
)

// windowLayout узнаёт AppImage именно запущенного окна. Переменные чужого
// AppImage, унаследованные отдельным клиентом, не выбирают установку.
func windowLayout() (*installation.Layout, error) {
	image := os.Getenv("APPIMAGE")
	dir := os.Getenv("APPDIR")
	if !filepath.IsAbs(image) || !filepath.IsAbs(dir) {
		return nil, nil
	}
	exe, err := os.Executable()
	if err != nil || exe != filepath.Join(dir, "grigdesk") {
		return nil, err
	}
	physical, err := filepath.EvalSymlinks(image)
	if err != nil {
		return nil, err
	}
	return openWindow(physical)
}

// Окно привязано к конкретному поколению. Устаревший процесс после
// переключения current не может запустить сервер нового комплекта.
func openWindow(image string) (*installation.Layout, error) {
	generation := filepath.Dir(filepath.Dir(image))
	parent := filepath.Dir(generation)
	if filepath.Base(parent) != "generations" || !installation.ValidVersion(filepath.Base(generation)) ||
		image != filepath.Join(generation, "desktop", "GrigDesk") {
		return nil, nil
	}
	layout, err := installation.Open(filepath.Dir(parent))
	if err != nil {
		return nil, err
	}
	current, err := layout.Current()
	if err != nil || current.Desktop == nil ||
		filepath.Join(layout.Receipt.Root, *current.Desktop, "GrigDesk") != image {
		_ = layout.Close()
		return nil, errors.New("installation_window_changed")
	}
	return layout, nil
}

// WindowRegistration отличает установленный клиент от отдельного комплекта.
// Только для отдельного клиента нужен поиск сервера по описанию в XDG.
func WindowRegistration() (*installation.Receipt, error) {
	layout, err := windowLayout()
	if err != nil || layout == nil {
		return nil, err
	}
	defer layout.Close()
	return &layout.Receipt, nil
}

// ConfirmWindow сообщает о первом успешном открытии после обновления.
// Привязку PID, версии, задания и готовность парного сервера проверяет maintenance.
func ConfirmWindow(ctx context.Context, version, releaseID string) error {
	layout, err := windowLayout()
	if err != nil || layout == nil {
		return err
	}
	defer layout.Close()
	return confirmBoot(ctx, layout, version, releaseID)
}

type windowJob struct {
	ID     string
	Stage  string
	Scope  string
	Intent *struct{ Nonce string }
}

// Не запускаем вспомогательный процесс при обычном старте. Из задания
// читаются только данные для подтверждения, путь запуска даёт квитанция.
func readWindowJob(layout *installation.Layout) (windowJob, error) {
	var job windowJob
	data, err := layout.ReadPrivate("update/job.json")
	if errors.Is(err, os.ErrNotExist) {
		return job, nil
	}
	if err != nil {
		return job, err
	}
	err = json.Unmarshal(data, &job)
	return job, err
}

// Одни и те же признаки процесса сопоставляются с AppImage старого окна
// при передаче управления и с новым поколением после запуска.
func windowOwner() (map[string]any, error) {
	pid := os.Getpid()
	start, dead := processidentity.Start(pid)
	exe, err := os.Executable()
	if dead || start == "" || err != nil {
		return nil, errors.New("release_process_owner_invalid")
	}
	return map[string]any{"pid": pid, "starttime": start, "executable": exe}, nil
}

// Для обоих запросов используем проверенный дескриптор maintenance.
// Независимо от рабочего каталога ярлыка helper стартует из корня установки.
func windowControl(ctx context.Context, layout *installation.Layout, action string,
	fields map[string]any) ([]byte, error) {
	fields["schema"] = 1
	body, err := json.Marshal(fields)
	if err != nil {
		return nil, err
	}
	helper, err := layout.Maintenance()
	if err != nil {
		return nil, err
	}
	defer helper.Close()
	command := helper.CommandContext(ctx, "control", action, "--json")
	command.Dir = layout.Receipt.Root
	command.Stdin = bytes.NewReader(body)
	command.Stderr = os.Stderr
	return command.Output()
}

// Версия приходит из самого бинарника. Задание другого поколения helper
// отклонит до записи подтверждения загрузки окна.
func confirmBoot(ctx context.Context, layout *installation.Layout, version, releaseID string) error {
	job, err := readWindowJob(layout)
	if err != nil || job.Stage != "applied_not_started" || job.Intent == nil || job.Scope == "server" {
		return err
	}
	owner, err := windowOwner()
	if err != nil {
		return err
	}
	_, err = windowControl(ctx, layout, "boot-proof", map[string]any{
		"jobId": job.ID, "nonce": job.Intent.Nonce, "version": version,
		"releaseId": releaseID, "process": owner,
	})
	return err
}

// ApplyWindowUpdate вызывается только явной командой установленного окна.
// Номер API получает сам клиент через проверенное подключение выбранной машины.
func ApplyWindowUpdate(ctx context.Context,
	remoteAPI func(context.Context, string) (uint64, uint64, error)) error {
	layout, err := windowLayout()
	if err != nil {
		return err
	}
	if layout == nil {
		return errors.New("maintenance_installation_required")
	}
	defer layout.Close()
	return applyReady(ctx, layout, remoteAPI)
}

// Готовое задание должно точно соответствовать режиму. В remote запрещаем
// остановку сервера и передаём только полученный от него диапазон API.
func applyReady(ctx context.Context, layout *installation.Layout,
	remoteAPI func(context.Context, string) (uint64, uint64, error)) error {
	job, err := readWindowJob(layout)
	if err != nil {
		return err
	}
	local := layout.Receipt.Mode == "local" && job.Scope == "pair"
	remote := layout.Receipt.Mode == "remote" && job.Scope == "desktop"
	if !local && !remote || job.Stage != "ready" || job.ID == "" {
		return errors.New("release_local_update_not_ready")
	}
	var api map[string]uint64
	if remote {
		profile := filepath.Join(layout.Receipt.UserData, "qt")
		if remoteAPI == nil || installation.CheckParents(profile) != nil {
			return errors.New("release_remote_api_unavailable")
		}
		major, minor, err := remoteAPI(ctx, profile)
		if err != nil {
			return err
		}
		api = map[string]uint64{"major": major, "minor": minor}
	}
	owner, err := windowOwner()
	if err != nil {
		return err
	}
	reply, err := windowControl(ctx, layout, "handoff", map[string]any{
		"jobId": job.ID, "desktop": owner, "stopLocal": local, "remoteApi": api,
	})
	if err != nil {
		return err
	}
	var handoff struct{ JobID, Nonce string }
	if json.Unmarshal(reply, &handoff) != nil || handoff.JobID != job.ID || handoff.Nonce == "" {
		return errors.New("release_handoff_invalid")
	}
	return launchWorker(ctx, layout, job.ID, handoff.Nonce)
}

// Остановку сервера и смену поколения выполняет только сам maintenance.
// Окно дожидается подтверждения работника именно для выданной попытки.
func launchWorker(ctx context.Context, layout *installation.Layout, jobID, nonce string) error {
	helper, err := layout.Maintenance()
	if err != nil {
		return err
	}
	defer helper.Close()
	// Worker должен пережить выход клиента. У него нет унаследованных
	// потоков окна, иначе команда запуска не дождётся закрытия канала.
	worker := helper.CommandContext(context.Background(), "apply", jobID)
	worker.Dir = layout.Receipt.Root
	worker.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := worker.Start(); err != nil {
		return err
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = worker.Wait()
	}()
	return awaitDrain(ctx, layout, jobID, nonce, done)
}

// После drained процесс обязан выйти, чтобы worker мог сменить указатель.
// Ответ от другой попытки того же задания распознаём по nonce.
func awaitDrain(ctx context.Context, layout *installation.Layout, id, nonce string,
	done <-chan struct{}) error {
	tick := time.NewTicker(100 * time.Millisecond)
	defer tick.Stop()
	for {
		var marker struct{ JobID, Nonce, State, Error string }
		data, err := layout.ReadPrivate("update/worker.json")
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		if err == nil && json.Unmarshal(data, &marker) == nil && marker.JobID == id && marker.Nonce == nonce {
			switch marker.State {
			case "drained":
				return nil
			case "failed":
				return errors.New(marker.Error)
			}
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-done:
			return errors.New("release_handoff_failed")
		case <-tick.C:
		}
	}
}
