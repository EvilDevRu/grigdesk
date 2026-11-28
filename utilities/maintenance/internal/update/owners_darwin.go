package update

import (
	"context"
	"errors"
	"path/filepath"
	"strings"

	"grigdesk.local/tools/utilities/internal/installation"
	"grigdesk.local/tools/utilities/internal/processidentity"
)

func validOwner(ctx context.Context, root, relative string, owner Process) bool {
	actual, code := processidentity.InspectDarwin(ctx, owner.PID)
	return code == 0 && actual.Starttime == owner.Starttime && actual.Executable == owner.Executable &&
		strings.HasPrefix(actual.Executable, filepath.Join(root, relative)+"/")
}

func previousOwnersStopped(ctx context.Context, layout *installation.Layout, job *Job, saved *Handoff) error {
	for _, part := range []string{"desktop", "server"} {
		relative := component(job.Previous, part)
		if relative == nil || part == "desktop" && job.Scope == "server" ||
			part == "server" && !saved.StopLocal {
			continue
		}
		pids, err := processidentity.DarwinPIDsWithPrefix(ctx, filepath.Join(layout.Receipt.Root, *relative))
		if err != nil {
			return errReleaseOwnerScanUnresolved
		}
		if len(pids) != 0 {
			return errReleaseOwnerActive
		}
	}
	return nil
}

func observeProcess(ctx context.Context, pid int) (Process, error) {
	actual, code := processidentity.InspectDarwin(ctx, pid)
	if code != 0 {
		return Process{}, errors.New("release_process_owner_invalid")
	}
	return Process{PID: pid, Starttime: actual.Starttime, Executable: actual.Executable}, nil
}

func processParent(pid int) int {
	actual, code := processidentity.InspectDarwin(context.Background(), pid)
	if code != 0 {
		return 0
	}
	return actual.PPID
}

func stopManualProcess(ctx context.Context, owner Process) error {
	current, code := processidentity.InspectDarwin(ctx, owner.PID)
	if code != 0 || current.Executable != owner.Executable || current.Starttime != owner.Starttime {
		return errors.New("release_server_owner_invalid")
	}
	if code := processidentity.TerminateDarwin(ctx, current); code != 0 && code != 3 {
		return errors.New("release_server_owner_invalid")
	}
	return nil
}
