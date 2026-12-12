//go:build linux

package host

import (
	"bytes"
	"os"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// Цензура среды находит живое дерево исполнителя по маркерам запуска
// и перестаёт находить его после выхода: это и есть проверяемый факт.
func TestRunEnvironmentCensus(t *testing.T) {
	markers := RunMarkers("7101", "a_"+strings.Repeat("c", 32), "PLAN")
	cmd := exec.Command("/bin/sleep", "30")
	cmd.Env = append(os.Environ(), markers...)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		t.Skipf("фикстура без /bin/sleep: %v", err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill() })

	deadline := time.Now().Add(5 * time.Second)
	for {
		pids, err := RunEnvironmentCensus(markers)
		if err != nil {
			t.Fatal(err)
		}
		if slices.Contains(pids, cmd.Process.Pid) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("цензура не нашла живой процесс: %v", pids)
		}
		time.Sleep(20 * time.Millisecond)
	}

	if err := cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_, _ = cmd.Process.Wait()
	if pids, err := RunEnvironmentCensus(markers); err != nil || len(pids) != 0 {
		t.Fatalf("после выхода цензура нашла %v (%v)", pids, err)
	}
}

// Чужая запись среды не считается совпадением целиком: сверяются точные
// элементы environ, а не подстроки внутри значений.
func TestRunEnvironmentCensusExactEntries(t *testing.T) {
	pids, err := RunEnvironmentCensus([]string{"PATH=" + os.Getenv("PATH")})
	if err != nil {
		t.Fatal(err)
	}
	for _, pid := range pids {
		raw, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/environ")
		if err != nil {
			continue
		}
		want := []byte("PATH=" + os.Getenv("PATH"))
		found := slices.ContainsFunc(bytes.Split(raw, []byte{0}), func(item []byte) bool {
			return bytes.Equal(item, want)
		})
		if !found {
			t.Fatalf("pid %d совпал без точного элемента среды", pid)
		}
	}
	if _, err := RunEnvironmentCensus(nil); err == nil {
		t.Fatal("пустой набор записей принят")
	}
}
