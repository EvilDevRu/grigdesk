//go:build linux && !android

package application

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"grigdesk.local/tools/client/core/platform/connection"
)

// SelectedServerAPI проверяет совместимость до передачи управления обновлению.
// При отсутствии ответа не подставляем версию клиента или постоянное значение.
func SelectedServerAPI(ctx context.Context, profile string) (uint64, uint64, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()

	data, failure := connection.ReadServerIdentity(ctx, profile)
	var identity struct {
		API struct{ Major, Minor *uint64 }
	}
	if failure != "" || json.Unmarshal(data, &identity) != nil ||
		identity.API.Major == nil || identity.API.Minor == nil {
		return 0, 0, errors.New("release_remote_api_unavailable")
	}
	return *identity.API.Major, *identity.API.Minor, nil
}
