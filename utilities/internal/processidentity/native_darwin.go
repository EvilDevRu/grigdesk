package processidentity

import (
	"context"
	"debug/macho"
	_ "embed"
	"encoding/binary"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"time"

	"golang.org/x/sys/unix"
)

//go:embed darwin-process-identity.asset
var darwinHelper []byte

type DarwinIdentity struct {
	PID        int    `json:"pid"`
	PPID       int    `json:"ppid"`
	PGID       int    `json:"pgid"`
	SID        int    `json:"sid"`
	UID        int    `json:"uid"`
	Starttime  string `json:"starttime"`
	State      string `json:"state"`
	Executable string `json:"executable"`
}

func InspectDarwin(ctx context.Context, pid int) (DarwinIdentity, int) {
	if pid <= 0 {
		return DarwinIdentity{}, 74
	}
	if _, dead := Start(pid); dead {
		return DarwinIdentity{}, 3
	}
	content, code := runDarwinHelper(ctx, "identity", strconv.Itoa(pid))
	if code != 0 {
		return DarwinIdentity{}, code
	}
	var result DarwinIdentity
	if len(content) > 8192 || json.Unmarshal(content, &result) != nil || result.PID != pid ||
		result.UID != os.Getuid() || result.Starttime == "" || !filepath.IsAbs(result.Executable) {
		return DarwinIdentity{}, 74
	}
	return result, 0
}

// TerminateDarwin проверяет инкарнацию и группу непосредственно перед SIGTERM.
func TerminateDarwin(ctx context.Context, owner DarwinIdentity) int {
	_, code := runDarwinHelper(ctx, "signal-stage-member", strconv.Itoa(owner.PID), owner.Starttime,
		strconv.Itoa(owner.SID), strconv.Itoa(owner.PGID), "TERM")
	return code
}

// DarwinPIDsWithPrefix подтверждает процессы в физическом каталоге поколения одним снимком.
func DarwinPIDsWithPrefix(ctx context.Context, directory string) ([]int, error) {
	content, code := runDarwinHelper(ctx, "installed-release-census", directory)
	var pids []int
	if code != 0 || len(content) > 1<<20 || json.Unmarshal(content, &pids) != nil || pids == nil {
		return nil, errors.New("release_process_owner_invalid")
	}
	return pids, nil
}

// Встроенный помощник обязан иметь ту же архитектуру, что и утилита.
// Для обеих разновидностей Mac используем одинаковую проверку заголовка.
func runDarwinHelper(ctx context.Context, argv ...string) ([]byte, int) {
	cpu := macho.CpuArm64
	if runtime.GOARCH == "amd64" {
		cpu = macho.CpuAmd64
	}
	if len(darwinHelper) < 32 || len(darwinHelper) > 8<<20 ||
		binary.LittleEndian.Uint32(darwinHelper) != macho.Magic64 ||
		binary.LittleEndian.Uint32(darwinHelper[4:]) != uint32(cpu) ||
		binary.LittleEndian.Uint32(darwinHelper[12:]) != uint32(macho.TypeExec) {
		return nil, 74
	}
	dir, err := os.MkdirTemp("", "grigdesk-process-")
	if err != nil {
		return nil, 74
	}
	defer os.RemoveAll(dir)
	file := filepath.Join(dir, "process-identity")
	if err := os.WriteFile(file, darwinHelper, 0o500); err != nil {
		return nil, 74
	}
	bounded, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	command := exec.CommandContext(bounded, file, argv...)
	command.Env = []string{}
	command.Dir = "/"
	content, err := command.Output()
	if err != nil {
		var status *exec.ExitError
		if errors.As(err, &status) && status.ExitCode() == 3 {
			return nil, 3
		}
		return nil, 74
	}
	return content, 0
}

func DarwinUIDPIDs() ([]int, error) {
	list, err := unix.SysctlKinfoProcSlice("kern.proc.uid", os.Getuid())
	if err != nil || len(list) > 65536 {
		return nil, errors.New("release_process_owner_invalid")
	}
	var result []int
	for _, process := range list {
		if process.Proc.P_pid > 0 && process.Proc.P_stat != 5 {
			result = append(result, int(process.Proc.P_pid))
		}
	}
	return result, nil
}

// DarwinLease закрепляет flock за тем же open file description, который держит родитель.
func DarwinLease(fd int) int {
	var info unix.Stat_t
	if unix.Fstat(fd, &info) != nil || info.Mode&unix.S_IFMT != unix.S_IFREG ||
		info.Mode&0o7777 != 0o600 || info.Nlink != 1 || info.Uid != uint32(os.Getuid()) {
		return 74
	}
	if err := unix.Flock(fd, unix.LOCK_EX|unix.LOCK_NB); err != nil {
		if errors.Is(err, unix.EWOULDBLOCK) {
			return 75
		}
		return 74
	}
	return 0
}
