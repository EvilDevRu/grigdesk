//go:build linux && !android

package host

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// TestOwnedActivityKeepsProcessAlive проверяет оба журнала по отдельности.
// Запись продолжается дольше порога простоя и позволяет команде выйти с собственным кодом.
func TestOwnedActivityKeepsProcessAlive(t *testing.T) {
	for _, destination := range []string{"stdout", "stderr"} {
		t.Run(destination, func(t *testing.T) {
			const idle = 500 * time.Millisecond
			const script = `for i in 1 2 3 4 5 6 7 8 9 10 11 12; do echo event; /bin/sleep 0.1; done`
			spec := activityFixture(t, script)
			spec.IdleTimeout = idle
			if destination == "stderr" {
				spec.Args[1] = "exec >&2; " + script
			}
			started := time.Now()
			result := RunProcess(t.Context(), spec)
			if result.RC != 0 || result.Err != nil || !result.OwnedTreeClosed || time.Since(started) <= idle {
				t.Fatalf("активный запуск: %+v, длительность %s", result, time.Since(started))
			}
		})
	}
}

// TestOwnedIdleTimeoutClosesTree проверяет подтверждение остановки всей сессии.
// Даже если shell обработал TERM штатным exit 0, исходом остаётся таймаут.
func TestOwnedIdleTimeoutClosesTree(t *testing.T) {
	const idle = 500 * time.Millisecond
	spec := activityFixture(t, `trap 'exit 0' TERM; echo event; /bin/sleep 60 & wait`)
	spec.IdleTimeout = idle
	var owner TreeOwner
	spec.RecordOwner = func(tree TreeOwner) error {
		owner = tree
		return nil
	}
	ctx, cancel := context.WithTimeout(t.Context(), 6*time.Second)
	defer cancel()
	result := RunProcess(ctx, spec)
	var timeout *ProcessTimeout
	if result.RC != 124 || !result.OwnedTreeClosed || !errors.As(result.Err, &timeout) ||
		timeout.ReasonCode != RunnerIdleTimeout || timeout.Elapsed < idle {
		t.Fatalf("простой: %+v", result)
	}
	assertOwnedSessionEmpty(t, owner)
}

// TestOwnedTimeoutCeilingStopsActiveProcess проверяет независимость потолка.
// В момент остановки события продолжают поступать чаще заданного idle.
func TestOwnedTimeoutCeilingStopsActiveProcess(t *testing.T) {
	const ceiling = 800 * time.Millisecond
	spec := activityFixture(t, `while :; do echo event; /bin/sleep 0.1; done`)
	spec.IdleTimeout, spec.Ceiling = 500*time.Millisecond, ceiling
	var owner TreeOwner
	spec.RecordOwner = func(tree TreeOwner) error {
		owner = tree
		return nil
	}
	started := time.Now()
	ctx, cancel := context.WithTimeout(t.Context(), 6*time.Second)
	defer cancel()
	result := RunProcess(ctx, spec)
	var timeout *ProcessTimeout
	if result.RC != 124 || !result.OwnedTreeClosed || !errors.As(result.Err, &timeout) ||
		timeout.ReasonCode != RunnerTimeoutCeiling || timeout.Elapsed != ceiling ||
		len(result.Stdout) == 0 || time.Since(started) < ceiling {
		t.Fatalf("потолок: %+v", result)
	}
	assertOwnedSessionEmpty(t, owner)
}

// activityFixture направляет оба потока в открытые хостом файлы живого запуска.
// Фикстура использует собственную сессию и не обращается к внешним исполнителям.
func activityFixture(t *testing.T, script string) Process {
	t.Helper()
	dir := t.TempDir()
	var logs []*os.File
	for _, name := range []string{"events.jsonl", "stderr.log"} {
		file, err := os.Create(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { file.Close() })
		logs = append(logs, file)
	}
	return Process{
		Path: "/bin/sh", Args: []string{"-c", script}, Owned: true,
		StdoutSink: logs[0], StderrSink: logs[1], ActivityLogs: logs,
	}
}
