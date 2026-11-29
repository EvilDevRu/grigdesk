package cli

import (
	"context"
	"errors"
	"fmt"
	"io"
	"path/filepath"
	"syscall"
	"time"

	"grigdesk.local/tools/utilities/factory/internal/hooks"
	"grigdesk.local/tools/utilities/factory/internal/route"
)

// checkDarwinAttempt читает закреплённый маршрут и ABI профиля до resume.
// Он не создаёт попытку, не меняет текущий каталог и не открывает канал агента.
func checkDarwinAttempt(r request, out, diagnostic io.Writer) int {
	input := makeLaunchRequest(r, diagnostic)
	attempt, err := input.Store.TryReadDecisionAttempt(input.Task, input.Attempt)
	if errors.Is(err, syscall.EWOULDBLOCK) {
		fmt.Fprintln(diagnostic, "FACTORY_ERROR=release_drain_busy")
		return 75
	}
	if err != nil {
		return fail(diagnostic, err)
	}
	if attempt.Profile != input.Profile || attempt.RoutesDir != input.RoutesDir || attempt.Terminal != "" {
		return fail(diagnostic, fmt.Errorf("проверка адресована другой или завершённой попытке"))
	}
	if expected := r.value("--expected-catalog-hash"); expected != "" && expected != attempt.CatalogHash {
		fmt.Fprintf(diagnostic, "FACTORY_ERROR=catalog_changed EXPECTED=%s ACTUAL=%s\n", expected, attempt.CatalogHash)
		return 75
	}
	pending, err := input.Store.PendingRuntimeMigration(attempt)
	if err != nil {
		fmt.Fprintln(diagnostic, "FACTORY_ERROR=factory_runtime_pin_invalid")
		return fail(diagnostic, err)
	}
	if pending {
		fmt.Fprintln(diagnostic, "FACTORY_ERROR=factory_runtime_pin_migration_pending")
		return 75
	}
	reader, err := route.NewBundleReader(attempt.RoutesDir, attempt.Profile)
	if err != nil {
		return fail(diagnostic, err)
	}
	bundle, err := reader.ReadRoute(attempt.RouteID, attempt.RouteHash)
	if err != nil {
		return fail(diagnostic, err)
	}
	mode, channel, err := hooks.DarwinAttemptABI(context.Background(), hooks.Invocation{
		Profile: input.ProfileFile, Directory: filepath.Dir(input.ProfileFile), Env: input.Environment,
		Timeout: 10 * time.Second, Owned: true,
	})
	if err != nil {
		return fail(diagnostic, err)
	}
	if channel {
		fmt.Fprintln(diagnostic, "FACTORY_ERROR=unsupported_macos_profile HOOK=agent_control")
		return 78
	}
	delivery, instrumentation := bundle.LaunchTopology()
	if mode == "shared" && instrumentation != "disabled" {
		return fail(diagnostic, fmt.Errorf("Go-инструментация Apple Silicon требует изолированную рабочую копию"))
	}
	return printLine(out, fmt.Sprintf("OK profile=%s catalog=%s route=%s delivery=%s instrumentation=%s",
		attempt.Profile, attempt.CatalogHash, attempt.RouteID, delivery, instrumentation))
}
