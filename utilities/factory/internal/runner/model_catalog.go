package runner

import (
	"cmp"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// ErrModelFamilyUnavailable отличает семейство, которого нет в каталоге, от недоступного
// каталога: первое — несовместимость политики с хостом, второе — временный отказ metadata.
var ErrModelFamilyUnavailable = errors.New("model_unavailable")

// catalogModelID разбирает id каталога CLI вида gpt-6.2-sol на версию и семейство.
// Записи без версии (gpt-reserve, codex-auto-review) семейством не являются.
var catalogModelID = regexp.MustCompile(`^[a-z][a-z0-9]*-(\d+(?:\.\d+)*)(?:-([a-z][a-z0-9]*))?$`)

// catalogModelRef — разобранный id каталога: числовые сегменты версии и семейство.
type catalogModelRef struct {
	version []int
	family  string
}

// parseCatalogModelID возвращает разбор id или false, если id не вида «префикс-версия[-семейство]».
func parseCatalogModelID(id string) (catalogModelRef, bool) {
	match := catalogModelID.FindStringSubmatch(id)
	if match == nil {
		return catalogModelRef{}, false
	}
	version, ok := parseCatalogVersion(match[1])
	if !ok {
		return catalogModelRef{}, false
	}
	return catalogModelRef{version: version, family: match[2]}, true
}

// parseCatalogVersion превращает «6.2.10» в числовые сегменты; нечисловой хвост не разбирается.
func parseCatalogVersion(text string) ([]int, bool) {
	parts := strings.Split(text, ".")
	version := make([]int, 0, len(parts))
	for _, part := range parts {
		value, err := strconv.Atoi(part)
		if err != nil {
			return nil, false
		}
		version = append(version, value)
	}
	return version, true
}

// compareCatalogVersions сравнивает версии по числовым сегментам: 6.10 новее 6.9, 6.2 новее 6;
// отсутствующие сегменты читаются как нули.
func compareCatalogVersions(left, right []int) int {
	size := max(len(left), len(right))
	for index := 0; index < size; index++ {
		var l, r int
		if index < len(left) {
			l = left[index]
		}
		if index < len(right) {
			r = right[index]
		}
		if order := cmp.Compare(l, r); order != 0 {
			return order
		}
	}
	return 0
}

// ResolveCatalogModel приводит запрос профиля к точному id из каталога исполнителя.
// Точный id и алиас возвращаются как есть. Иначе запрос читается как FAMILY: пустая версия
// или latest выбирает старшую версию семейства, точная версия — эту запись. Семейство
// без записей — явная ошибка, а не передача имени семейства в CLI: движок не рассчитывает
// на алиасы CLI, которые каталог может перестать давать. Один резолвер обслуживает
// и Dispatch, и редактор настроек этапа, иначе карточка расходится с запуском.
func ResolveCatalogModel(models []StageModel, requested, version string) (string, error) {
	requested = strings.TrimSpace(requested)
	if requested == "" {
		return "", nil
	}
	for _, model := range models {
		if model.ID == requested {
			return model.ID, nil
		}
	}
	for _, model := range models {
		if slices.Contains(model.Aliases, requested) {
			return model.ID, nil
		}
	}
	wanted := strings.TrimSpace(version)
	if wanted == "" || wanted == "latest" {
		wanted = ""
	}
	var wantedVersion []int
	if wanted != "" {
		parsed, ok := parseCatalogVersion(wanted)
		if !ok {
			return "", fmt.Errorf("%w: версия %q не разбирается", ErrModelFamilyUnavailable, wanted)
		}
		wantedVersion = parsed
	}
	var best string
	var bestVersion []int
	for _, model := range models {
		ref, ok := parseCatalogModelID(model.ID)
		if !ok || ref.family != requested {
			continue
		}
		if wantedVersion != nil && compareCatalogVersions(ref.version, wantedVersion) != 0 {
			continue
		}
		if best == "" || compareCatalogVersions(ref.version, bestVersion) > 0 {
			best, bestVersion = model.ID, ref.version
		}
	}
	if best == "" {
		return "", fmt.Errorf("%w: семейство %q", ErrModelFamilyUnavailable, requested)
	}
	return best, nil
}
