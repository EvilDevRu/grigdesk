package runner

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestQwenAdapterArgs(t *testing.T) {
	run := adapterFixture(t)
	run.Binary = fakeRunnerCLI(t, run.Worktree, "pinned-qwen", "")
	run.CacheDirectory = filepath.Join(run.Worktree, "dsh-cache")
	run.Environment = append(run.Environment, "QWEN_API_KEY=fixture")
	// Qwen идёт через общий Harness: обёртка обязана получить кэш DeepSeek,
	// а модельный ключ этапа не должен попадать ни в argv, ни в переменные обёртки.
	body := `[ "$QWEN_API_KEY" = fixture ] || exit 71` + "\n" +
		`[ "$GRIGDESK_DEEPSEEK_CACHE_DIR" = "` + run.CacheDirectory + `" ] || exit 72` + "\n" +
		submitFixtureResult
	wrapper := fakeRunnerCLI(t, run.Worktree, "node", body)
	policy := routePolicy{filesystem: "state-only"}
	out, err := runQwenAdapter(run, wrapper, policy, "qwen3-coder", "канарейка промпта")
	if err != nil || out.Terminal.Result != "done" {
		t.Fatalf("исход: %+v %v", out, err)
	}
	log := filepath.Join(run.Worktree, "node.calls")
	argv := checkFixtureFile(t, log, "--bin\n"+run.Binary+"\n", "--mode\nstate-only\n",
		"--cwd\n"+run.Store.StateDir+"\n")
	prompt := fixtureOption(t, argv, "--prompt-file")
	info, statErr := os.Stat(prompt)
	if statErr != nil || info.Mode().Perm() != 0600 || strings.Contains(argv, "канарейка промпта") ||
		strings.Contains(argv, "QWEN_API_KEY") {
		t.Fatalf("fingerprint транспорта: %v", statErr)
	}
	checkFixtureFile(t, prompt, "канарейка промпта")
}
