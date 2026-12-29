package runner

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"grigdesk.local/tools/utilities/factory/internal/host"
)

// minimaxFixture даёт тесту собственный вход без токенов, отдельный checkout и
// точный путь к локальному ACP-двойнику. Поиск настоящего mcode здесь не нужен.
func minimaxFixture(t *testing.T) (DispatchRequest, func(string)) {
	t.Helper()
	if runtime.GOOS != "linux" {
		t.Skip("Фикстура проверяет вариант изоляции MiniMax через bubblewrap на Linux")
	}
	if err := exec.Command("/usr/bin/bwrap", "--unshare-net", "--ro-bind", "/", "/", "--", "/bin/true").Run(); err != nil {
		t.Skipf("Нет доступного bubblewrap: %v", err)
	}
	run := adapterFixture(t)
	repo, err := filepath.Abs(filepath.Join("..", "..", "..", ".."))
	if err != nil {
		t.Fatal(err)
	}
	home := filepath.Join(run.Worktree, "account")
	work := filepath.Join(run.Worktree, "checkout")
	for _, dir := range []string{filepath.Join(home, "auth"), work} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	for _, file := range []string{filepath.Join(home, "auth", "auth.json"), filepath.Join(work, "fixture")} {
		if err := os.WriteFile(file, []byte("{}"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	fake, err := os.ReadFile(filepath.Join(repo, "tests", "engine", "fixtures", "minimax-acp.mjs"))
	if err != nil {
		t.Fatal(err)
	}
	env := []string{
		"PATH=" + os.Getenv("PATH"), "HOME=" + run.Worktree, "GRIGDESK_MINIMAX_HOME=" + home,
		"GRIGDESK_CODEX_BIN=" + fakeRunnerCLI(t, run.Worktree, "backup", submitFixtureResult),
		"MINIMAX_API_KEY=sentinel-private", "",
	}
	change := func(scenario string) {
		bin := filepath.Join(run.Worktree, scenario+".mjs")
		if err := os.WriteFile(bin, fake, 0700); err != nil {
			t.Fatal(err)
		}
		env[len(env)-1] = "GRIGDESK_MINIMAX_BIN=" + bin
	}
	change("ok")
	return DispatchRequest{
		Store: run.Store, Task: run.Identity.Task, Attempt: run.Identity.Attempt, Stage: run.Identity.Stage,
		Profile: "demo-profile", Node: "build", Factory: run.Factory, FactoryHome: filepath.Join(repo, "engine"),
		Worktree: work, Filesystem: "workspace-write", Prompt: "fixture-task", Timeout: 20 * time.Second,
		Environment: env, Config: map[string]string{
			"PROJECT_RUNNER_PRIMARY": "minimax", "MODEL_DEFAULT_MINIMAX_EFFORT": "xhigh",
		},
	}, change
}

// TestMinimaxAdapter проверяет полный проход от проверки CLI до записи результата.
// Одни и те же корни используются с разными правами и новой сессией в каждой эпохе.
func TestMinimaxAdapter(t *testing.T) {
	req, change := minimaxFixture(t)
	stages := []StageAdmission{{Key: req.Stage}}
	ready, err := Preflight(t.Context(), req, stages)
	if err != nil || !ready["minimax"] {
		t.Fatalf("preflight: %v, %v", ready, err)
	}
	for _, scenario := range []string{"readonly", "ok", "transactional", "m3", "flash"} {
		change(scenario)
		req.Filesystem = "workspace-write"
		expected, model := "modified", "MiniMax-M4"
		if scenario == "m3" {
			model = "MiniMax-M3"
			req.Config["MODEL_DEFAULT_MINIMAX_EFFORT"] = ""
		} else if scenario == "flash" {
			model = "MiniMax-M3.1-Flash"
			req.Config["MODEL_DEFAULT_MINIMAX_EFFORT"] = "medium"
		}
		if scenario == "m3" || scenario == "flash" {
			req.Config["MODEL_DEFAULT_MINIMAX_EXACT"] = model
		}
		if scenario == "readonly" {
			req.Filesystem, expected = "state-only", "{}"
		} else if scenario == "transactional" {
			req.Filesystem = "transactional-write"
		}
		result, err := Dispatch(t.Context(), req)
		if err != nil || result.Provider != "minimax" || result.Classification != "ok" ||
			result.Terminal.State != "committed" || !result.OwnedTreeClosed {
			t.Fatalf("%s: %+v, %v", scenario, result, err)
		}
		dir := filepath.Dir(req.Store.StatusRequestDir(result.Run))
		events := checkFixtureFile(t, filepath.Join(dir, "events.jsonl"), model, "inputTokens", "17", "minimax_activity")
		if strings.Contains(events, "sentinel-private") {
			t.Fatal("закрытые данные в событиях")
		}
		checkFixtureFile(t, filepath.Join(dir, "last.md"), "ready")
		checkFixtureFile(t, filepath.Join(req.Worktree, "fixture"), expected)
		checkFixtureFile(t, filepath.Join(req.Store.StateDir, "agent.txt"), "ok")
		checkFixtureFile(t, filepath.Join(req.Store.StateDir, "t8101.pipeline"), "SIZE=M")
	}
	change("unsupported")
	if _, err := Preflight(t.Context(), req, stages); err == nil || !strings.Contains(err.Error(), "minimax:version") {
		t.Fatalf("ожидался отказ из-за версии CLI, получили %v", err)
	}
	change("ok")
	req.Environment = append(req.Environment, "GRIGDESK_MINIMAX_HOME="+filepath.Join(t.TempDir(), "missing"))
	if _, err := Preflight(t.Context(), req, stages); err == nil || !strings.Contains(err.Error(), "minimax:login") {
		t.Fatalf("ожидалось требование входа, получили %v", err)
	}
}

// TestMinimaxAdmission отличает отказ входа до передачи задачи от потери ответа.
// Ошибка, сбой настройки и неполный ход не разрешают запуск второй модели.
func TestMinimaxAdmission(t *testing.T) {
	req, change := minimaxFixture(t)
	req.Config["PROJECT_RUNNER_FAILOVER"] = "codex"
	before := []string{"model", "permissionMode", "thinkingEffort", "reset"}
	for _, scenario := range append(before, "after", "truncated", "empty", "replaced") {
		change(scenario)
		result, err := Dispatch(t.Context(), req)
		if result.Provider != "minimax" || result.Classification != "unknown" || err == nil {
			t.Fatalf("%s: непредвиденная сдача или повтор: %+v, %v", scenario, result, err)
		}
		dir := filepath.Dir(req.Store.StatusRequestDir(result.Run))
		events := checkFixtureFile(t, filepath.Join(dir, "events.jsonl"), "wrapper_error")
		if strings.Contains(events, "sentinel-private") {
			t.Fatal("ошибка содержит сырой текст CLI")
		}
		if strings.Contains(events, "minimax_start") == slices.Contains(before, scenario) {
			t.Fatalf("%s: нарушена граница отправки prompt: %s", scenario, events)
		}
		if result.Terminal.State == "committed" {
			t.Fatal("принята незавершённая сдача")
		}
	}
	change("auth")
	if result, err := Dispatch(t.Context(), req); err != nil || result.Provider != "codex" ||
		result.Terminal.State != "committed" {
		t.Fatalf("отказ до prompt не передал работу резерву: %+v, %v", result, err)
	}
	change("ok")
	req.Config["MODEL_DEFAULT_MINIMAX_EXACT"] = "MiniMax-M3"
	if result, err := Dispatch(t.Context(), req); err != nil || result.Provider != "codex" {
		t.Fatalf("недопустимое усилие M3 должно отсеиваться до запуска: %+v, %v", result, err)
	}
}

// TestMinimaxRejectedRun исключает автоматический повтор при потере квитанции
// движка, даже если локальная обёртка уже вернула успешный код выхода.
func TestMinimaxRejectedRun(t *testing.T) {
	run := adapterFixture(t)
	result, err := run.minimaxTerminal(host.ProcessResult{OwnedTreeClosed: true}, nil)
	if err == nil || result.Classification != "unknown" || result.RC == 0 {
		t.Fatalf("потеря квитанции должна остановить этап: %+v, %v", result, err)
	}
}

// TestMinimaxGuard не разрешает незаметно выбрать mcode из PATH при отсутствии
// записи сервера или запустить ход в окружении с запретом вызова модели.
func TestMinimaxGuard(t *testing.T) {
	req, _ := minimaxFixture(t)
	file := filepath.Join(t.TempDir(), "external.json")
	if err := os.WriteFile(file, []byte(`{"schemaVersion":1,"providers":{}}`), 0600); err != nil {
		t.Fatal(err)
	}
	req.Environment = append(req.Environment, "FACTORY_EXTERNAL_CLI_DESCRIPTOR="+file)
	if _, err := prepareCandidate(req, "minimax"); err == nil {
		t.Fatal("использована незакреплённая копия внешнего CLI")
	}
	req.Environment[len(req.Environment)-1] = "FACTORY_FORBID_LIVE=1"
	result, err := Dispatch(t.Context(), req)
	if err == nil || result.Classification != "unknown" || result.Terminal.State == "committed" {
		t.Fatalf("запрет живого запуска не сработал: %+v, %v", result, err)
	}
	dir := filepath.Dir(req.Store.StatusRequestDir(result.Run))
	events := checkFixtureFile(t, filepath.Join(dir, "events.jsonl"), "wrapper_error")
	if strings.Contains(events, "minimax_start") {
		t.Fatal("обёртка начала работу с моделью при запрете живых вызовов")
	}
}

// TestMinimaxStop дожидается подтверждённого начала работы и отменяет живую эпоху.
// После отмены владелец должен подтвердить завершение дерева без сдачи результата.
func TestMinimaxStop(t *testing.T) {
	req, change := minimaxFixture(t)
	change("stop")
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	started := filepath.Join(req.Store.StateDir, "started")
	go func() {
		ticker := time.NewTicker(30 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if _, err := os.Stat(started); err == nil {
					cancel()
					return
				}
			}
		}
	}()
	result, err := Dispatch(ctx, req)
	if !errors.Is(err, context.Canceled) || result.RC != 130 || !result.OwnedTreeClosed {
		t.Fatalf("отмена: %+v, %v", result, err)
	}
	checkFixtureFile(t, started, "started")
}

// TestMinimaxClass фиксирует единственное доказательство для повтора.
// Смешанный журнал, два события или одна цифра не подтверждают отказ до prompt.
func TestMinimaxClass(t *testing.T) {
	const auth = `{"event":"wrapper_error","code":"auth_required","phase":"pre_prompt"}`
	if minimaxClass(77, []byte(auth+"\n")) != "provider_unavailable" ||
		minimaxClass(1, []byte(auth)) != "unknown" {
		t.Fatal("неверная обработка кода отказа входа")
	}
	for _, event := range []string{
		"", auth + "\n" + auth, `{"event":"minimax_start"}` + "\n" + auth,
		strings.Replace(auth, "pre_prompt", "sent", 1),
		strings.Replace(auth, "auth_required", "minimax_no_result", 1),
		strings.Replace(auth, "{", `{"phase":"sent",`, 1),
	} {
		if minimaxClass(77, []byte(event)) != "unknown" {
			t.Fatalf("разрешён повтор при неоднозначном отказе %q", event)
		}
	}
}
