package catalog

import (
	"encoding/json"
	"time"

	"grigdesk.local/tools/client/core/internal/directory"
	"grigdesk.local/tools/client/core/platform/connection"
)

const previewLifetime = 24 * time.Hour

// Сохраняем только данные меню. Команды, доступ, возможность уточнять ход,
// установку и обновления окно получает исключительно из живого ответа.
type previewProvider struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Color string `json:"color"`
}

type previewModel struct {
	ID            string           `json:"id"`
	Name          string           `json:"name"`
	Provider      string           `json:"provider"`
	ProviderName  string           `json:"providerName,omitempty"`
	ProviderColor string           `json:"providerColor,omitempty"`
	Efforts       []string         `json:"efforts"`
	DefaultEffort string           `json:"defaultEffort,omitempty"`
	Speeds        []string         `json:"chatSpeedModes"`
	Modes         []directory.Mode `json:"modes"`
	Extra         bool             `json:"extra,omitempty"`
}

type preview struct {
	Schema int               `json:"schema"`
	Saved  time.Time         `json:"saved"`
	Topbar []previewProvider `json:"topbar"`
	Models []previewModel    `json:"models"`
}

// Пустой ответ завершённой проверки окончательно убирает прошлый список.
// Обычная ошибка загрузки сюда не попадает и оставляет снимок на месте.
func encodePreview(rows Catalog) []byte {
	if len(rows.Topbar) == 0 {
		return nil
	}
	snapshot := preview{Schema: 1, Saved: time.Now()}
	for _, p := range rows.Topbar {
		snapshot.Topbar = append(snapshot.Topbar, previewProvider{ID: p.ID, Name: p.Name, Color: p.Color})
	}
	for _, m := range rows.Models {
		snapshot.Models = append(snapshot.Models, previewModel{
			ID:            m.ID,
			Name:          m.Name,
			Provider:      m.Provider,
			ProviderName:  m.ProviderName,
			ProviderColor: m.ProviderColor,
			Efforts:       m.Efforts,
			DefaultEffort: m.DefaultEffort,
			Speeds:        m.Speeds,
			Modes:         m.Modes,
			Extra:         m.Extra,
		})
	}
	data, _ := json.Marshal(snapshot)
	return data
}

// Повторное кодирование оставляет только разрешённые поля, даже если
// локальный файл отличается от записанного клиентом. Сеть не ждём.
func previewPacket(port int) []byte {
	var snapshot preview
	if json.Unmarshal(connection.ReadPreview(port), &snapshot) != nil ||
		snapshot.Schema != 1 || len(snapshot.Topbar) == 0 {
		return nil
	}
	if age := time.Since(snapshot.Saved); age < 0 || age > previewLifetime {
		return nil
	}
	listed := make(map[string]bool, len(snapshot.Topbar))
	for _, p := range snapshot.Topbar {
		if !validProviderID(p.ID) || listed[p.ID] {
			return nil
		}
		listed[p.ID] = true
	}
	for _, m := range snapshot.Models {
		if !listed[m.Provider] || m.ID == "" {
			return nil
		}
	}
	data, _ := json.Marshal(struct {
		Preview preview `json:"preview"`
	}{snapshot})
	return data
}
