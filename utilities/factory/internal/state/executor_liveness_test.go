package state

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"grigdesk.local/tools/utilities/factory/internal/host"
)

// Живость исполнителя сводится чистой функцией: в тестах подставляются зонд
// /proc и цензура среды, поэтому сценарии не зависят от реальных процессов.
func TestExecutorVerdict(t *testing.T) {
	owner := host.ProcessIdentity{PID: 42, Group: 42, Session: 42, Start: "100", Boot: "b"}
	aliveProbe := func(host.ProcessIdentity) bool { return true }
	deadProbe := func(host.ProcessIdentity) bool { return false }
	census := func(found bool, ok bool) func() ([]int, bool) {
		return func() ([]int, bool) {
			if !ok {
				return nil, false
			}
			if found {
				return []int{77}, true
			}
			return nil, true
		}
	}

	t.Run("живой владелец из записи подтверждает исполнителя", func(t *testing.T) {
		verdict, _ := executorVerdict([]host.ProcessIdentity{owner}, aliveProbe, census(false, true))
		if verdict != ExecutorAlive {
			t.Fatalf("verdict=%s", verdict)
		}
	})

	t.Run("процесс с маркерами запуска в среде подтверждает исполнителя", func(t *testing.T) {
		// Владелец из подчистенной записи мёртв, но дерево живо в лице потомка:
		// цензура среды находит процесс, и повтор запуска остаётся запрещённым.
		verdict, found := executorVerdict([]host.ProcessIdentity{owner}, deadProbe, census(true, true))
		if verdict != ExecutorAlive || len(found) != 1 {
			t.Fatalf("verdict=%s found=%v", verdict, found)
		}
	})

	t.Run("пустая цензура среды доказывает потерю", func(t *testing.T) {
		verdict, _ := executorVerdict(nil, aliveProbe, census(false, true))
		if verdict != ExecutorLost {
			t.Fatalf("verdict=%s", verdict)
		}
	})

	t.Run("мёртвые владельцы при недоступной цензуре доказывают потерю", func(t *testing.T) {
		verdict, _ := executorVerdict([]host.ProcessIdentity{owner}, deadProbe, census(false, false))
		if verdict != ExecutorLost {
			t.Fatalf("verdict=%s", verdict)
		}
	})

	t.Run("недоступные источники не дают вывода", func(t *testing.T) {
		verdict, _ := executorVerdict(nil, deadProbe, census(false, false))
		if verdict != ExecutorUnknown {
			t.Fatalf("verdict=%s", verdict)
		}
	})
}

// Запись активного запуска другой попытки или завершённого запуска не даёт
// вывода о живости: закрытие поверх чужого результата недопустимо.
func TestReadActiveStageRunRejectsForeignRecords(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "runs", "t7101"), 0700); err != nil {
		t.Fatal(err)
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()

	attempt := "a_" + strings.Repeat("c", 32)
	record := func(state string) string {
		return fmt.Sprintf("SCHEMA=1\nRUN_ID=r%s\nEPOCH=3\nSTATE=%s\nTOKEN_HASH=%s\nATTEMPT_ID=%s\n",
			strings.Repeat("a", 32), state, strings.Repeat("b", 64), attempt)
	}
	write := func(text string) {
		t.Helper()
		path := filepath.Join("runs", "t7101", "PLAN.active")
		if err := root.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			t.Fatal(err)
		}
		if err := root.WriteFile(path, []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
	}

	write(record("active"))
	foreign := "a_" + strings.Repeat("d", 32)
	if _, _, ok, err := readActiveStageRun(root, "7101", "PLAN", foreign); ok || err != nil {
		t.Fatalf("чужая попытка принята: ok=%v %v", ok, err)
	}
	write(record("committed"))
	if _, _, ok, err := readActiveStageRun(root, "7101", "PLAN", attempt); ok || err != nil {
		t.Fatalf("завершённый запуск принят: ok=%v %v", ok, err)
	}

	write(record("active"))
	runID, epoch, ok, err := readActiveStageRun(root, "7101", "PLAN", attempt)
	if err != nil || !ok || runID != "r"+strings.Repeat("a", 32) || epoch != 3 {
		t.Fatalf("своя запись отвергнута: %s %d ok=%v %v", runID, epoch, ok, err)
	}
}
