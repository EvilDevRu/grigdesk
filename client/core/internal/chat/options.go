package chat

import (
	"slices"

	"grigdesk.local/tools/client/core/internal/directory"
)

// Complete требует пару из идентификатора исполнителя и имени модели.
// Проверка используется и для отправки, и для операций с памятью.
func (m ModelRef) Complete() bool {
	return m.Provider != "" && m.Model != ""
}

// Режимы доступа зависят от исполнителя. При исчезновении модели или одного из её
// параметров из каталога для сохранения требуется повторный выбор человеком.
func (o Options) SupportedBy(all []directory.Model) bool {
	if !o.ModelRef.Complete() {
		return false
	}
	for _, model := range all {
		if model.Provider != o.ModelRef.Provider || model.ID != o.ModelRef.Model {
			continue
		}
		mode := slices.ContainsFunc(model.Modes, func(m directory.Mode) bool {
			return !m.Explicit && m.ID == o.Mode
		})
		return (mode || (o.Mode == "" && len(model.Modes) == 0)) &&
			(o.Effort == "" || slices.Contains(model.Efforts, o.Effort)) &&
			(o.Speed == "" || slices.Contains(model.Speeds, o.Speed))
	}
	return false
}
