package cli

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestProfileCheckQuick(t *testing.T) {
	physical, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	profiles, state := filepath.Join(physical, "fixture profiles"), filepath.Join(physical, "caller state")
	profile := filepath.Join(profiles, "demo-profile")
	for _, dir := range []string{profile, state} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	canary := filepath.Join(state, "canary")
	for file, content := range map[string]string{
		canary:                               "исходное состояние",
		filepath.Join(profile, "graph.json"): `{"capabilities":[],"launchable":false}`,
		filepath.Join(profile, "profile.sh"): "touch \"$STATE_DIR/неожиданный-хук\"\n",
	} {
		if err := os.WriteFile(file, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("HOME", physical)
	t.Setenv("STATE_DIR", state)
	t.Setenv("FACTORY_STATE", state)
	t.Setenv("FACTORY_PROFILES_DIR", profiles)

	for _, args := range [][]string{
		{"profile-check", "demo-profile", "--quick"},
		{"profile-check", "--quick", "demo-profile"},
		{"profile-check", "--quick"},
		{"profile-check", "demo-profile", "--host-preflight", "--quick"},
	} {
		var out, diag bytes.Buffer
		rc := Run(args, &out, &diag)
		if rc != 0 || !strings.Contains(out.String(), "задач не ведёт") {
			t.Errorf("argv=%q rc=%d stdout=%q stderr=%q", args, rc, out.String(), diag.String())
		}
	}
	entries, err := os.ReadDir(state)
	if err != nil || len(entries) != 1 || entries[0].Name() != "canary" {
		t.Fatalf("проверка изменила состояние: %v, %v", entries, err)
	}
	contents, err := os.ReadFile(canary)
	if err != nil || string(contents) != "исходное состояние" {
		t.Fatalf("canary=%q, ошибка=%v", contents, err)
	}
}

func TestProfileCheckHostMetadata(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	profile := filepath.Join(root, "profiles", "fixture")
	bin := filepath.Join(root, "bin")
	for _, dir := range []string{profile, bin} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	files := map[string]string{
		filepath.Join(profile, "graph.json"): `{"capabilities":["route-v2"]}`,
		filepath.Join(profile, "runners.env"): "RUNNERS_SCHEMA=1\nCONFIG_REVISION=1\n" +
			"RUNNERS_COVERAGE=required\nPROJECT_RUNNER_PRIMARY=codex\n",
		filepath.Join(profile, "profile.sh"): `
profile_workspace_mode() { printf 'isolated\n'; }
profile_repositories() { printf 'app\t/source\t/worktree\n'; }
profile_project_context() { printf '{"stack":["fixture"],"guardrails":[]}\n'; }
profile_source_branch() { printf 'task-71\n'; }
profile_container() { printf 'fixture\n'; }
profile_stand_alive() { return 0; }
`,
		filepath.Join(bin, "codex"): `#!/bin/bash
if [[ $# -ne 1 || "$1" != --version ]]; then exit 97; fi
printf '%s\n' "$1" >> "$PROBE_LOG"
printf 'codex-cli 0.42.0\n'
`,
	}
	for path, content := range files {
		if err := os.WriteFile(path, []byte(content), 0700); err != nil {
			t.Fatal(err)
		}
	}
	log := filepath.Join(root, "probe.log")
	t.Setenv("HOME", root)
	t.Setenv("PATH", bin+string(os.PathListSeparator)+"/usr/bin:/bin")
	t.Setenv("FACTORY_PROFILES_DIR", filepath.Dir(profile))
	t.Setenv("FACTORY_FORBID_LIVE", "1")
	t.Setenv("PROBE_LOG", log)
	args := []string{"profile-check", "fixture", "--host-preflight", "--quick"}

	t.Setenv("RUN_HOST_PREFLIGHT", "0")
	var out, diagnostic bytes.Buffer
	if rc := Run(args, &out, &diagnostic); rc != 1 ||
		!strings.Contains(out.String(), "RUN_HOST_PREFLIGHT=1") {
		t.Fatalf("отказ без допуска: rc=%d stdout=%s stderr=%s", rc, &out, &diagnostic)
	}
	if _, err := os.Stat(log); !os.IsNotExist(err) {
		t.Fatalf("без допуска вызвана проба: %v", err)
	}

	t.Setenv("RUN_HOST_PREFLIGHT", "1")
	out.Reset()
	if rc := Run(args, &out, &diagnostic); rc != 0 ||
		!strings.Contains(out.String(), "host preflight готов") {
		t.Fatalf("metadata preflight: rc=%d stdout=%s stderr=%s", rc, &out, &diagnostic)
	}
	data, err := os.ReadFile(log)
	if err != nil || string(data) != "--version\n" {
		t.Fatalf("argv пробы=%q, ошибка=%v", data, err)
	}
}

// Профиль проверяет и резервных исполнителей. GLM обязан пройти ту же проверку
// режима и поставки, что и у движка, без запуска модели и без передачи ключей.
func TestProfileCheckHostGLM(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	home := filepath.Join(root, "engine")
	helpers := filepath.Join(root, "server", "runtime", "helpers")
	if err := os.MkdirAll(helpers, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(home, 0700); err != nil {
		t.Fatal(err)
	}

	dsh := filepath.Join(root, "deepseek")
	node := filepath.Join(root, "node")
	helper := filepath.Join(helpers, "glm-runtime-info.mjs")
	wrapper := filepath.Join(helpers, "glm-runner.mjs")
	for path, body := range map[string]string{
		dsh:     "#!/bin/sh\nexit 71\n",
		wrapper: "запуск исполнителя запрещён",
		helper:  "проба совместимости GLM",
		node: `#!/bin/bash
set -eu
[[ $# == 4 && $1 == "${0%/*}/server/runtime/helpers/glm-runtime-info.mjs" ]]
[[ $2 == --probe && $3 == --binary && $4 == "${0%/*}/deepseek" ]]
[[ -z ${ZAI_API_KEY:-}${ZAI_CODING_API_KEY:-}${DEEPSEEK_API_KEY:-} ]]
case "${GRIGDESK_GLM_API_MODE:-}" in
    api|coding-plan) echo glm-ready ;;
    *) echo '{"code":"glm_factory_mode_unsupported","message":"hidden-output"}' >&2; exit 1 ;;
esac
`,
	} {
		if err := os.WriteFile(path, []byte(body), 0700); err != nil {
			t.Fatal(err)
		}
	}

	t.Setenv("FACTORY_HOME", home)
	t.Setenv("FACTORY_EXTERNAL_CLI_DESCRIPTOR", "")
	t.Setenv("GRIGDESK_DEEPSEEK_NODE_BIN", node)
	t.Setenv("GRIGDESK_DEEPSEEK_BIN", dsh)
	t.Setenv("GRIGDESK_DEEPSEEK_CACHE_DIR", "")
	t.Setenv("ZAI_API_KEY", "dummy")
	t.Setenv("ZAI_CODING_API_KEY", "dummy")
	t.Setenv("DEEPSEEK_API_KEY", "dummy")
	cfg := map[string]string{"STAGE_BUILD_FAILOVER": "glm"}
	for _, mode := range []string{"api", "coding-plan"} {
		t.Setenv("GRIGDESK_GLM_API_MODE", mode)
		if err := probeProfileProviders(context.Background(), cfg, root); err != nil {
			t.Fatalf("отклонён рабочий режим %s: %v", mode, err)
		}
	}

	t.Setenv("GRIGDESK_GLM_API_MODE", "")
	err = probeProfileProviders(context.Background(), cfg, root)
	if err == nil || !strings.Contains(err.Error(), "glm:access_mode") ||
		strings.Contains(err.Error(), "hidden-output") {
		t.Fatalf("ожидалась безопасная причина отказа GLM: %v", err)
	}
}
