package cli

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"syscall"
	"time"

	"grigdesk.local/tools/utilities/factory/internal/engine"
	"grigdesk.local/tools/utilities/factory/internal/host"
)

// commitDecisionRuntime передаёт анонимный FD выбранному writer до изменения попытки.
func commitDecisionRuntime(ctx context.Context, input engine.DecisionRequest, diagnostic io.Writer) (int, error) {
	var descriptor syscall.Stat_t
	if err := syscall.Fstat(3, &descriptor); err != nil ||
		(descriptor.Mode&syscall.S_IFMT != syscall.S_IFIFO && descriptor.Mode&syscall.S_IFMT != syscall.S_IFSOCK) {
		fmt.Fprintln(diagnostic, "FACTORY_ERROR=factory_runtime_context_missing")
		return 78, nil
	}
	if !filepath.IsAbs(input.Runtime.Node) || !filepath.IsAbs(input.Runtime.Helper) {
		fmt.Fprintln(diagnostic, "FACTORY_ERROR=factory_runtime_context_invalid")
		return 78, nil
	}
	channel := os.NewFile(3, "factory runtime context")
	defer channel.Close()
	result := host.RunProcess(ctx, host.Process{
		Path: input.Runtime.Node,
		Args: []string{input.Runtime.Helper, "commit-legacy", input.Task, input.Attempt, input.Profile, input.Store.ControlDir},
		Env:  input.Environment, Files: []*os.File{channel}, Timeout: 35 * time.Second,
		StderrSink: diagnostic,
	})
	return result.RC, result.Err
}
