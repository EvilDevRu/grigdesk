//go:build !darwin

package cli

import (
	"context"
	"errors"
	"io"

	"grigdesk.local/tools/utilities/factory/internal/engine"
)

func commitDecisionRuntime(context.Context, engine.DecisionRequest, io.Writer) (int, error) {
	return 78, errors.New("host runtime context поддерживается на Darwin")
}
