package runner

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"grigdesk.local/tools/utilities/factory/internal/state"
)

// TestCodexWorkspaceRoots проверяет конечные аргументы адаптера.
// Каталоги проекта, служебных записей и соседних запусков не выдаются по общему родителю.
func TestCodexWorkspaceRoots(t *testing.T) {
	run := adapterFixture(t)
	parent := run.Worktree
	run.Worktree = filepath.Join(parent, "backend")
	second := filepath.Join(parent, "frontend")
	for _, dir := range []string{run.Worktree, second} {
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	run.Worktrees = []string{run.Worktree, second, second}
	policy := routePolicy{filesystem: "workspace-write"}
	args, cwd, err := codexArgs(run, policy)
	if err != nil || cwd != run.Worktree {
		t.Fatalf("cwd=%s, ошибка %v", cwd, err)
	}
	var roots []string
	for i, arg := range args {
		if arg == "--add-dir" {
			roots = append(roots, args[i+1])
		}
	}
	if !slices.Equal(roots, []string{second}) {
		t.Fatalf("дополнительные корни %q", roots)
	}
	for _, filesystem := range []string{"state-only", "transactional-write"} {
		args, _, failure := codexArgs(run, routePolicy{filesystem: filesystem})
		if failure != nil || slices.Contains(args, second) {
			t.Fatalf("%s: %v %v", filesystem, args, failure)
		}
	}
	link := filepath.Join(parent, "link")
	if err := os.Symlink(second, link); err != nil {
		t.Fatal(err)
	}
	for _, dir := range []string{parent, run.Dir, run.Store.StateDir, run.Store.ControlDir, link, ".",
		second + "/.."} {
		run.Worktrees = []string{run.Worktree, dir}
		if _, _, err := codexArgs(run, policy); err == nil {
			t.Fatalf("допущен каталог %q", dir)
		}
	}
}

// TestDispatchStageOutput проверяет отказ до запуска, затем новый заход без
// результата и штатный повтор. Каждой эпохе достаётся отдельный пустой каталог.
func TestDispatchStageOutput(t *testing.T) {
	run := adapterFixture(t)
	dir := run.Worktree
	checkout := filepath.Join(dir, "checkout")
	if err := os.Mkdir(checkout, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "codex")
	script := `#!/bin/bash
set -euo pipefail
if [[ ${1:-} == --version ]]; then echo "codex-cli 0.172.0"; exit 0; fi
base=$(dirname "$0")
grep -Fq -- "$FACTORY_STAGE_OUTPUT"
[[ ! -e "$FACTORY_STAGE_OUTPUT" ]]
printf '%s\n' "$FACTORY_STAGE_OUTPUT" >> "$base/paths"
if [[ "$(wc -l < "$base/paths")" == 1 ]]; then
  echo 'черновик' > "$FACTORY_STAGE_OUTPUT"
  exit 0
fi
echo 'готово' > "$FACTORY_STAGE_OUTPUT"
` + submitFixtureResult
	if err := os.WriteFile(path, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	input := DispatchRequest{
		Store: run.Store, Task: run.Identity.Task, Profile: "demo-profile", Attempt: run.Identity.Attempt,
		Stage: "BUILD", Node: "build", Factory: run.Factory, Filesystem: "workspace-write",
		Worktree: checkout, Worktrees: []string{checkout}, Prompt: "общий адрес", NoResultRetries: 1,
		Environment: append(slices.Clone(run.Environment), "GRIGDESK_CODEX_BIN="+path),
		Config:      map[string]string{"PROJECT_RUNNER_PRIMARY": "codex"},
		PrepareOutput: func(id state.RunIdentity) (*state.RunOutput, string, error) {
			return nil, "", os.ErrPermission
		},
	}
	first, err := Dispatch(t.Context(), input)
	if !errors.Is(err, ErrStageOutputPreparation) || !errors.Is(err, os.ErrPermission) ||
		!first.OwnedTreeClosed || !first.Run.Valid() {
		t.Fatalf("отказ подготовки: %+v, %v", first, err)
	}
	input.PrepareOutput = func(id state.RunIdentity) (*state.RunOutput, string, error) {
		out, err := run.Store.NewRunOutput(id, "report")
		if err != nil {
			return nil, "", err
		}
		return out, "путь " + out.Path(), nil
	}
	result, err := Dispatch(t.Context(), input)
	if err != nil || result.Output == nil || result.Terminal.Result != "done" {
		t.Fatalf("повтор: %+v, %v", result, err)
	}
	paths := strings.Split(strings.TrimSpace(checkFixtureFile(t, filepath.Join(dir, "paths"))), "\n")
	if len(paths) != 2 || paths[0] == paths[1] || paths[1] != result.Output.Path() ||
		result.Run.Epoch != first.Run.Epoch+2 {
		t.Fatalf("адреса разных запусков: %q, эпоха %d", paths, result.Run.Epoch)
	}
	checkFixtureFile(t, paths[0], "черновик")
	checkFixtureFile(t, paths[1], "готово")
}
