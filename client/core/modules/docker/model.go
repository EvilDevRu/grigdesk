// Package docker владеет проекцией Docker Engine для нативной панели.
// Доступ к демону, настройкам и разрешениям остаётся у сервера GrigDesk.
package docker

import (
	"encoding/json"
	"regexp"
	"slices"
)

var (
	objectID     = regexp.MustCompile(`^[0-9a-f]{12,64}$`)
	imageID      = regexp.MustCompile(`^(sha256:)?[0-9a-f]{12,64}$`)
	resourceName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$`)
	targets      = []string{"containers", "images", "volumes", "networks", "buildCache"}
)

type period int

// Период может быть сохранён числом или строкой из поля ввода.
// Неудачное значение оставляет стандартный интервал, заданный до чтения.
func (v *period) UnmarshalJSON(data []byte) error {
	var number json.Number
	if json.Unmarshal(data, &number) == nil {
		if seconds, err := number.Int64(); err == nil && seconds >= 1 && seconds <= 60 {
			*v = period(seconds)
		}
	}
	return nil
}

type settings struct {
	AllowExec          bool   `json:"allowExec"`
	AllowVolumeRemoval bool   `json:"allowVolumeRemoval"`
	AllowImagePruneAll bool   `json:"allowImagePruneAll"`
	Interval           period `json:"statsIntervalSeconds"`
}

type portMapping struct {
	Published int      `json:"published"`
	Target    int      `json:"target"`
	Protocol  string   `json:"protocol"`
	Hosts     []string `json:"hosts"`
}

type compose struct {
	Project string `json:"project"`
	Service string `json:"service"`
}

// Аргументы процесса, метки и пути рабочей копии хоста не входят
// в карточку. Точка монтирования здесь всегда внутри контейнера.
type mount struct {
	Name        string `json:"name"`
	Type        string `json:"type"`
	Destination string `json:"destination"`
	RW          bool   `json:"rw"`
}

type container struct {
	ID      string        `json:"id"`
	Name    string        `json:"name"`
	Image   string        `json:"image"`
	State   string        `json:"state"`
	Health  string        `json:"health"`
	Status  string        `json:"status"`
	Ports   []portMapping `json:"ports"`
	Compose *compose      `json:"compose"`
	// Связи нужны автономному примеру для пересчёта занятых ресурсов.
	Networks []string `json:"-"`
	Mounts   []mount  `json:"-"`
}

type networkLink struct {
	Name    string `json:"name"`
	IP      string `json:"ip"`
	Gateway string `json:"gateway"`
}

type inspection struct {
	ID            string        `json:"id"`
	User          string        `json:"user"`
	CreatedAt     string        `json:"createdAt"`
	StartedAt     string        `json:"startedAt"`
	FinishedAt    string        `json:"finishedAt"`
	ExitCode      *int          `json:"exitCode"`
	RestartCount  int           `json:"restartCount"`
	RestartPolicy string        `json:"restartPolicy"`
	Mounts        []mount       `json:"mounts"`
	Networks      []networkLink `json:"networks"`
}

type image struct {
	ID       string   `json:"id"`
	Tags     []string `json:"tags"`
	Size     int64    `json:"size"`
	Dangling bool     `json:"dangling"`
	InUse    bool     `json:"inUse"`
	UsedBy   []string `json:"usedBy"`
}

type volume struct {
	Name    string   `json:"name"`
	Driver  string   `json:"driver"`
	Size    *int64   `json:"size"`
	InUse   bool     `json:"inUse"`
	UsedBy  []string `json:"usedBy"`
	Compose string   `json:"compose"`
}

type network struct {
	ID         string   `json:"id"`
	Name       string   `json:"name"`
	Driver     string   `json:"driver"`
	Builtin    bool     `json:"builtin"`
	Subnets    []string `json:"subnets"`
	Containers int      `json:"containers"`
}

type inventory struct {
	Containers []container `json:"containers"`
	Images     []image     `json:"images"`
	Volumes    []volume    `json:"volumes"`
	Networks   []network   `json:"networks"`
}

// Полная группа восстанавливается из исходного списка до фильтрации.
// Неполный ответ не должен выглядеть как пустой демон или безымянная строка.
func (v inventory) valid() bool {
	if v.Containers == nil || v.Images == nil || v.Volumes == nil || v.Networks == nil {
		return false
	}
	seen := make(map[string]bool)
	for _, c := range v.Containers {
		if !objectID.MatchString(c.ID) || c.Name == "" || c.State == "" || seen[c.ID] {
			return false
		}
		seen[c.ID] = true
	}
	for _, i := range v.Images {
		if !imageID.MatchString(i.ID) || i.Size < 0 {
			return false
		}
	}
	for _, v := range v.Volumes {
		if v.Name == "" {
			return false
		}
	}
	for _, n := range v.Networks {
		if !objectID.MatchString(n.ID) || n.Name == "" || n.Containers < 0 {
			return false
		}
	}
	return true
}

type disk struct {
	Total       int       `json:"total"`
	Size        int64     `json:"size"`
	Reclaimable int64     `json:"reclaimable"`
	Stopped     int       `json:"stopped"`
	Unused      int       `json:"unused"`
	Dangling    *untagged `json:"dangling,omitempty"`
}

type untagged struct {
	Count int   `json:"count"`
	Size  int64 `json:"size"`
}

type usage struct {
	Source     string `json:"source"`
	ComputedAt string `json:"computedAt"`
	Cached     bool   `json:"cached"`
	Containers *disk  `json:"containers"`
	Images     *disk  `json:"images"`
	Volumes    *disk  `json:"volumes"`
	Networks   *disk  `json:"networks"`
	BuildCache *disk  `json:"buildCache"`
}

// Если одной из категорий или оценки безымянных образов нет,
// нельзя предлагать человеку неполный расчёт перед удалением.
func (u usage) valid() bool {
	return slices.Contains([]string{"daemon", "computed"}, u.Source) &&
		u.ComputedAt != "" && u.Containers != nil && u.Images != nil && u.Images.Dangling != nil &&
		u.Volumes != nil && u.Networks != nil && u.BuildCache != nil
}

type outcome struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	OK      bool   `json:"ok"`
	Message string `json:"message,omitempty"`
}

type reclaimed struct {
	Removed int    `json:"removed"`
	Freed   int64  `json:"freed"`
	Error   string `json:"error,omitempty"`
}

type Reply struct {
	Inventory *inventory           `json:"inventory,omitempty"`
	Settings  *settings            `json:"settings,omitempty"`
	Inspect   *inspection          `json:"inspect,omitempty"`
	Usage     *usage               `json:"usage,omitempty"`
	Results   []outcome            `json:"results,omitempty"`
	Report    map[string]reclaimed `json:"report,omitempty"`
	Error     string               `json:"error,omitempty"`
}
