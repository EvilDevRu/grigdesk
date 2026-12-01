package engine

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"grigdesk.local/tools/utilities/factory/internal/hooks"
	"grigdesk.local/tools/utilities/factory/internal/runner"
	"grigdesk.local/tools/utilities/factory/internal/state"
)

// TestRunnerRequestStageResultCheck проверяет доставку переменной только от профиля.
// Прежнее значение из окружения запуска удаляется при недоступной проверке.
func TestRunnerRequestStageResultCheck(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	profile := filepath.Join(root, "profile.sh")
	check := filepath.Join(root, "проверка сдачи")
	if err := os.WriteFile(check, []byte("#!/bin/sh\nexit 0\n"), 0700); err != nil {
		t.Fatal(err)
	}
	e := execution{
		request: LaunchRequest{Store: state.Store{ControlDir: root}, Log: io.Discard,
			Environment: []string{"FACTORY_STAGE_RESULT_CHECK=/inherited"}},
		attempt:      state.Attempt{Task: "81"},
		runnerConfig: map[string]string{"PROJECT_RUNNER_PRIMARY": "codex"},
		invoke:       hooks.Invocation{Profile: profile, Directory: root, Env: []string{"CHECK=" + check}},
	}
	for _, tc := range []struct{ name, profile, want string }{
		{"объявлен", `profile_stage_result_check() { printf '%s\n' "$CHECK"; }`, check},
		{"нет хука", "", ""},
		{"нет файла", `profile_stage_result_check() { printf '%s\n' "$CHECK.absent"; }`, ""},
		{"относительный путь", `profile_stage_result_check() { printf '%s\n' 'проверка сдачи'; }`, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := os.WriteFile(profile, []byte(tc.profile), 0600); err != nil {
				t.Fatal(err)
			}
			request, err := e.runnerRequest(t.Context(), state.StageSnapshot{CurrentNode: "tests"},
				map[string]any{"policy": map[string]any{"filesystem": "state-only"}}, "TESTS", "Фикстура")
			if err != nil {
				t.Fatal(err)
			}
			found := slices.IndexFunc(request.Environment, func(entry string) bool {
				return strings.HasPrefix(entry, "FACTORY_STAGE_RESULT_CHECK=")
			})
			if tc.want == "" && found >= 0 || tc.want != "" &&
				(found < 0 || request.Environment[found] != "FACTORY_STAGE_RESULT_CHECK="+tc.want) {
				t.Fatalf("окружение запуска: %v", request.Environment)
			}
		})
	}
}

func TestWorkspaceSnapshotPreservesSplitIndex(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	git := func(args ...string) {
		t.Helper()
		command := exec.CommandContext(t.Context(), "git", args...)
		command.Dir = root
		if output, err := command.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v: %s", args, err, output)
		}
	}
	write := func(name, content string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(root, name), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	git("init", "-q", "--template=")
	write("tracked.txt", "same bytes\n")
	git("add", "tracked.txt")
	git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "fixture")
	git("config", "diff.autoRefreshIndex", "true")
	git("update-index", "--split-index")
	index := filepath.Join(root, ".git/index")
	read := func() ([]byte, os.FileInfo) {
		t.Helper()
		data, err := os.ReadFile(index)
		if err != nil {
			t.Fatal(err)
		}
		info, err := os.Stat(index)
		if err != nil {
			t.Fatal(err)
		}
		return data, info
	}
	before, original := read()
	e := execution{workspace: hooks.Workspace{Repositories: []hooks.Repository{{Name: "fixture", Worktree: root}}}}
	e.invoke.Env = os.Environ()
	snapshot := func() []byte {
		t.Helper()
		proof, err := e.snapshotWorkspace(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		return proof
	}
	baseline := snapshot()
	write("replacement", "same bytes\n")
	if err := os.Rename(filepath.Join(root, "replacement"), filepath.Join(root, "tracked.txt")); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(baseline, snapshot()) {
		t.Fatal("замена inode с тем же содержимым изменила снимок")
	}
	write("tracked.txt", "different bytes\n")
	if bytes.Equal(baseline, snapshot()) {
		t.Fatal("снимок пропустил изменение tracked-файла")
	}
	after, final := read()
	if !os.SameFile(original, final) || !original.ModTime().Equal(final.ModTime()) || !bytes.Equal(before, after) {
		t.Fatal("проверка рабочего дерева изменила Git index")
	}
}

// TestRunnerRequestCarriesMetadataScope проверяет доверенный вход dispatcher.
// Повреждение или исчезновение CLI ограничивают только допуск скорости.
func TestRunnerRequestCarriesMetadataScope(t *testing.T) {
	root := t.TempDir()
	store := state.Store{StateDir: filepath.Join(root, "state"), ControlDir: filepath.Join(root, "control")}
	if err := os.Mkdir(store.StateDir, 0700); err != nil {
		t.Fatal(err)
	}
	routes := filepath.Join(root, "routes")
	publisher := filepath.Join("..", "..", "..", "..", "tests", "engine", "fixtures", "routes-publish.mjs")
	cmd := exec.CommandContext(t.Context(), "node", publisher, routes, "Metadata scope", "null")
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=" + root}
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("публикация маршрута: %v: %s", err, output)
	}
	attempt, rc, err := store.BeginAttempt(state.BeginInput{
		Task: "8101", Profile: "demo-profile", RoutesDir: routes,
	})
	if rc != 0 || err != nil {
		t.Fatalf("фикстура попытки: rc=%d: %v", rc, err)
	}
	attempt, err = store.SelectRoute(attempt.Task, attempt.ID, "debug")
	if err != nil {
		t.Fatal(err)
	}
	cli := filepath.Join(root, "codex")
	if err := os.WriteFile(cli, []byte("#!/bin/sh\nexit 4\n"), 0700); err != nil {
		t.Fatal(err)
	}
	environment := []string{"GRIGDESK_CODEX_BIN=" + cli, "GRIGDESK_CLAUDE_BIN=/absent", "HOME=" + root}
	if _, err := runner.SaveStageMetadataScope(attempt, store, root, environment); err != nil {
		t.Fatal(err)
	}
	e := execution{
		request: LaunchRequest{Store: store, Environment: environment, Log: io.Discard},
		attempt: attempt, runnerConfig: map[string]string{"PROJECT_RUNNER_PRIMARY": "codex"},
	}
	e.invoke.Directory = root
	read := func() *state.StageMetadataScope {
		t.Helper()
		request, err := e.runnerRequest(t.Context(), state.StageSnapshot{CurrentNode: "build"},
			map[string]any{"policy": map[string]any{"filesystem": "workspace-write"}}, "BUILD", "fixture")
		if err != nil {
			t.Fatal(err)
		}
		return request.MetadataScope
	}
	scope, _ := store.ReadStageMetadataScope(attempt)
	if got := read(); scope.Fingerprint() == "" || got.Fingerprint() != scope.Fingerprint() {
		t.Fatalf("запуск не получил подтверждённый снимок: %+v", got)
	}
	file := filepath.Join(store.ControlDir, "protocol-v2", "tasks", "t"+attempt.Task,
		"attempts", attempt.ID, "runner-metadata.json")
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	if got := read(); got != nil {
		t.Fatalf("отсутствующая запись активна: %+v", got)
	}
	foreign := *scope
	foreign.Attempt = "a_0123456789abcdef0123456789abcdef"
	raw, err := json.Marshal(foreign)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, raw, 0600); err != nil {
		t.Fatal(err)
	}
	if got := read(); got != nil {
		t.Fatalf("чужая запись активна: %+v", got)
	}
	if err := store.WriteStageMetadataScope(attempt, *scope); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(cli); err != nil {
		t.Fatal(err)
	}
	if got := read(); got == nil || len(got.Providers) != 0 {
		t.Fatalf("исчезнувший CLI остался в записи: %+v", got)
	}
}
