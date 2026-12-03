package runner

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// TestQwenStageModelsUsesWorktree проверяет совпадение источника metadata и запуска.
// Слой рабочего дерева должен перекрывать путь, пришедший от сервера.
func TestQwenStageModelsUsesWorktree(t *testing.T) {
	catalog := `{"schema":1,"models":[{"id":"qwen3.8-max(openai)","efforts":["","none","medium"]}]}`
	request, cli := catalogFixture(t, catalog)
	node := environmentMap(request.Environment)["NODE_BIN"]
	body := `#!/bin/sh
[ "$GRIGDESK_QWEN_CONFIG_ROOT" = "$PWD" ] || exit 4
printf '%s\n' '` + catalog + `'
`
	if err := os.WriteFile(node, []byte(body), 0700); err != nil {
		t.Fatal(err)
	}
	env := []string{"GRIGDESK_QWEN_CONFIG_ROOT=" + filepath.Join(request.Worktree, "server-root")}
	models, err := stageModels(t.Context(), request, Candidate{Provider: "qwen", Binary: cli,
		Node: node, Run: Run{Environment: env}}, true)
	if err != nil || len(models) != 1 || !slices.Equal(models[0].Efforts, []string{"", "none", "medium"}) {
		t.Fatalf("каталог рабочего дерева: %v, %v", models, err)
	}
}

func TestQwenAdapterArgs(t *testing.T) {
	run := adapterFixture(t)
	run.Binary = fakeRunnerCLI(t, run.Worktree, "pinned-qwen", "")
	run.Effort = "medium"
	run.CacheDirectory = filepath.Join(run.Worktree, "dsh-cache")
	run.Environment = append(run.Environment, "QWEN_API_KEY=fixture")
	// Qwen идёт через общий Harness: обёртка обязана получить кэш DeepSeek,
	// а модельный ключ этапа не должен попадать ни в argv, ни в переменные обёртки.
	body := `[ "$QWEN_API_KEY" = fixture ] || exit 71` + "\n" +
		`[ "$GRIGDESK_DEEPSEEK_CACHE_DIR" = "` + run.CacheDirectory + `" ] || exit 72` + "\n" +
		submitFixtureResult
	wrapper := fakeRunnerCLI(t, run.Worktree, "node", body)
	policy := routePolicy{filesystem: "state-only"}
	out, err := runQwenAdapter(run, wrapper, policy, "qwen3.8-max(openai)", "канарейка промпта")
	if err != nil || out.Terminal.Result != "done" {
		t.Fatalf("исход: %+v %v", out, err)
	}
	log := filepath.Join(run.Worktree, "node.calls")
	argv := checkFixtureFile(t, log, "--bin\n"+run.Binary+"\n", "--mode\nstate-only\n",
		"--cwd\n"+run.Store.StateDir+"\n", "--model\nqwen3.8-max(openai)\n", "--effort\nmedium\n")
	prompt := fixtureOption(t, argv, "--prompt-file")
	info, statErr := os.Stat(prompt)
	if statErr != nil || info.Mode().Perm() != 0600 || strings.Contains(argv, "канарейка промпта") ||
		strings.Contains(argv, "QWEN_API_KEY") {
		t.Fatalf("fingerprint транспорта: %v", statErr)
	}
	checkFixtureFile(t, prompt, "канарейка промпта")
}
