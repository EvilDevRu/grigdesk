//go:build linux && !android

package desktop

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

// Окно привязано к desktop активной версии. Для подтверждения используем
// проверяемую копию helper, которая только записывает полученный запрос.
func TestWindowRegistration(t *testing.T) {
	home := t.TempDir()
	root := filepath.Join(home, "install")
	const id = "76543210-0000-0000-0000-000000000001"
	const version = "generations/1.0.0"
	for _, dir := range []string{version + "/bin", version + "/desktop", "update"} {
		if err := os.MkdirAll(filepath.Join(root, dir), 0700); err != nil {
			t.Fatal(err)
		}
	}
	save := func(file string, value any) {
		t.Helper()
		data, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, file), data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	save("installation.json", map[string]any{
		"format": 1, "installationId": id, "uid": os.Getuid(), "root": root,
		"mode": "remote", "channel": "release", "dataHome": home + "/data", "userData": home + "/profile",
	})
	save("current.json", map[string]any{
		"format": 2, "installationId": id, "floor": "1.0.0",
		"desktop": version + "/desktop", "server": nil, "control": version,
	})
	if layout, err := openWindow(home + "/GrigDesk"); err != nil || layout != nil {
		t.Fatal("Отдельное окно ошибочно выбрало установку", err)
	}
	if _, err := openWindow(root + "/generations/0.9.0/desktop/GrigDesk"); err == nil {
		t.Fatal("Принято устаревшее поколение")
	}
	layout, err := openWindow(filepath.Join(root, version, "desktop/GrigDesk"))
	if err != nil || layout == nil || layout.Receipt.Mode != "remote" {
		t.Fatal("Не найдено активное окно", err)
	}
	defer layout.Close()

	const release = "release/1.0.0/abcdef"
	confirm := func() {
		t.Helper()
		if err := confirmBoot(t.Context(), layout, "1.0.0", release); err != nil {
			t.Fatal(err)
		}
	}
	confirm()
	save("update/job.json", map[string]string{"stage": "ready"})
	confirm()

	const helper = "#!/bin/sh\ntest \"$*\" = \"control boot-proof --json\" || exit 1\ncat >proof\n"
	if err := os.WriteFile(root+"/update/maintenance", []byte(helper), 0700); err != nil {
		t.Fatal(err)
	}
	save("update/maintenance.json", map[string]any{
		"schema": 1, "installationId": id, "size": len(helper),
		"sha256": fmt.Sprintf("%x", sha256.Sum256([]byte(helper))),
	})
	save("update/job.json", map[string]any{
		"id": "task", "stage": "applied_not_started", "intent": map[string]string{"nonce": "token"},
	})
	confirm()
	data, err := os.ReadFile(root + "/proof")
	var proof struct {
		JobID, Nonce, ReleaseID, Version string
		Process                          struct {
			PID                   int
			Starttime, Executable string
		}
	}
	if err != nil || json.Unmarshal(data, &proof) != nil || proof.Nonce != "token" || proof.JobID != "task" ||
		proof.ReleaseID != release || proof.Version != "1.0.0" || proof.Process.PID != os.Getpid() ||
		proof.Process.Starttime == "" || proof.Process.Executable == "" {
		t.Fatal("Неверное подтверждение окна", string(data), err)
	}

	// Готовое задание другой установки или только окна не разрешает
	// командой обновления пары остановить сервер.
	save("update/job.json", map[string]string{"id": "task", "stage": "ready", "scope": "pair"})
	err = applyReady(t.Context(), layout, nil)
	if err == nil || err.Error() != "release_local_update_not_ready" {
		t.Fatal("Удалённый профиль допустил применение пары", err)
	}
	save("update/job.json", map[string]string{"id": "task", "stage": "ready", "scope": "desktop"})
	err = applyReady(t.Context(), layout, nil)
	if err == nil || err.Error() != "release_remote_api_unavailable" {
		t.Fatal("Готовое задание принято без проверки API", err)
	}

	// Фиксируем содержимое запроса до запуска рабочего процесса. Нарочно
	// возвращаем пустой ответ, чтобы передача не завершилась без подтверждения.
	const capture = "#!/bin/sh\ntest \"$*\" = \"control handoff --json\" || exit 1\ncat >request\n"
	if err := os.WriteFile(root+"/update/maintenance", []byte(capture), 0700); err != nil {
		t.Fatal(err)
	}
	save("update/maintenance.json", map[string]any{
		"schema": 1, "installationId": id, "size": len(capture),
		"sha256": fmt.Sprintf("%x", sha256.Sum256([]byte(capture))),
	})
	api := func(_ context.Context, profile string) (uint64, uint64, error) {
		if profile != home+"/profile/qt" {
			t.Fatal("Запрошена другая машина", profile)
		}
		return 0, 7, nil
	}
	if err := applyReady(t.Context(), layout, api); err == nil || err.Error() != "release_handoff_invalid" {
		t.Fatal("Ответ без подтверждения принят", err)
	}
	raw, err := os.ReadFile(root + "/request")
	var request struct {
		StopLocal *bool
		RemoteAPI map[string]uint64
	}
	if err != nil || json.Unmarshal(raw, &request) != nil || request.StopLocal == nil || *request.StopLocal ||
		len(request.RemoteAPI) != 2 || request.RemoteAPI["major"] != 0 || request.RemoteAPI["minor"] != 7 {
		t.Fatal("Неверное разрешение обновления клиента", string(raw), err)
	}

	done := make(chan struct{})
	close(done)
	save("update/worker.json", map[string]string{"jobId": "task", "nonce": "previous", "state": "drained"})
	if err := awaitDrain(t.Context(), layout, "task", "current", done); err == nil {
		t.Fatal("Принято подтверждение предыдущей попытки")
	}
	save("update/worker.json", map[string]string{"jobId": "task", "nonce": "current", "state": "drained"})
	if err := awaitDrain(t.Context(), layout, "task", "current", done); err != nil {
		t.Fatal("Не принято подтверждение текущей попытки", err)
	}
}
