// Package showcase связывает нативный редактор с серверными презентациями.
// В окно не передаются адреса записи, пути, политика и секреты подключения.
package showcase

import (
	"regexp"
	"slices"
	"strings"
	"unicode/utf16"

	"grigdesk.local/tools/client/core/internal/audio"
)

const base = "/api/showcase"

var (
	objectID  = regexp.MustCompile("^[a-z0-9]{10,32}$")
	sceneID   = regexp.MustCompile("^scene-[a-f0-9]{10}$")
	profileID = regexp.MustCompile("^[a-z0-9][a-z0-9_-]{0,40}$")
	sandboxID = regexp.MustCompile("^[1-9][0-9]{0,18}$")
	taskID    = regexp.MustCompile("^[0-9]{1,12}$")
	mediaID   = regexp.MustCompile("^(frame|final|subtitles|audio)-[a-f0-9]{12}$")
	voiceID   = regexp.MustCompile("^[^:[:space:][:cntrl:]]+:[^:[:space:][:cntrl:]]+$")
)

type Query struct {
	Kind, ID, RunID, ArtifactID string
	SceneID, TakeID             string
	Revision                    int64
	Form                        *Form
	Edit                        *Edit
	Replace                     bool
}

type Form struct {
	Title, TaskID, Note string
	VoiceRef, Pace      string
	Target              *Ref
	Reconnect           bool
}

type Edit struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Narration string `json:"narration"`
	Caption   string `json:"caption"`
	Subtitle  string `json:"subtitleText"`
}

type Page struct {
	Error    string    `json:"error,omitempty"`
	Message  string    `json:"message,omitempty"`
	Overview *Overview `json:"overview,omitempty"`
	Voices   []Voice   `json:"voices,omitempty"`
	Project  *Project  `json:"project,omitempty"`
	Run      *Run      `json:"run,omitempty"`
	Image    string    `json:"image,omitempty"`
}

type Ref struct {
	Kind string `json:"kind"`
	ID   string `json:"id"`
}

type Option struct {
	Ref       Ref    `json:"ref"`
	Profile   string `json:"profile"`
	Label     string `json:"label"`
	TaskTitle string `json:"taskTitle"`
	Status    string `json:"status"`
	Reason    string `json:"reason"`
	Warning   string `json:"warning"`
}

type Summary struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	TargetLabel string `json:"targetLabel"`
	State       string `json:"state"`
	SceneCount  int    `json:"sceneCount"`
	HasFinal    bool   `json:"hasFinal"`
	UpdatedAt   string `json:"updatedAt"`
}

type Overview struct {
	Projects []Summary `json:"projects"`
	Targets  []Option  `json:"targets"`
	Runs     []Run     `json:"buildRuns"`
	Limits   struct {
		Seconds int `json:"maxTotalSeconds"`
	} `json:"limits"`
}

type Voice struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Language string `json:"language"`
	Engine   string `json:"engine"`
	Cloud    bool   `json:"cloud"`
	Pace     bool   `json:"pace"`
}

type Source struct {
	TaskID *string `json:"taskId"`
	Note   string  `json:"note"`
}

type Target struct {
	Status  string `json:"status"`
	Reason  string `json:"reason"`
	Warning string `json:"warning"`
	Scope   struct {
		Label        string   `json:"targetLabel"`
		Profile      string   `json:"profile"`
		Warning      string   `json:"warning"`
		Revision     string   `json:"buildRevision"`
		Capabilities []string `json:"capabilities"`
		Environment  string   `json:"environment"`
		Screens      []struct {
			ID    string `json:"id"`
			Title string `json:"title"`
		} `json:"screens"`
	} `json:"scope"`
}

type Artifact struct {
	ID       string `json:"id"`
	Kind     string `json:"kind"`
	Size     int64  `json:"byteSize"`
	Duration int64  `json:"durationMs"`
}

type Final struct {
	Video     Artifact  `json:"video"`
	Subtitles *Artifact `json:"subtitles"`
	Current   bool      `json:"current"`
	BuiltAt   string    `json:"builtAt"`
}

type Action struct {
	Kind     string  `json:"kind"`
	TargetID string  `json:"targetId"`
	MS       int     `json:"ms"`
	Delta    float64 `json:"delta"`
}

type Scene struct {
	Edit
	Order     int       `json:"order"`
	Screen    string    `json:"screenId"`
	Continues bool      `json:"continuesPrevious"`
	Actions   []Action  `json:"actions"`
	Stale     bool      `json:"stale"`
	Frame     *Artifact `json:"frame"`
	Audio     *Artifact `json:"audio"`
	Timing    *struct {
		Total int `json:"totalMs"`
	} `json:"timing"`
	AudioSource struct {
		Kind string `json:"kind"`
		Take *struct {
			Engine string `json:"engine"`
			Voice  string `json:"voice"`
			Peaks  []int  `json:"peaks"`
		} `json:"take,omitempty"`
	} `json:"audioSource"`
	Checks []struct {
		Status string `json:"status"`
		Reason string `json:"reason"`
	} `json:"checks"`
}

type Project struct {
	Version        int      `json:"schemaVersion"`
	ID             string   `json:"id"`
	Title          string   `json:"title"`
	Revision       int64    `json:"revision"`
	Ref            *Ref     `json:"ref"`
	Target         *Target  `json:"target"`
	Source         *Source  `json:"source"`
	ScriptSource   *Source  `json:"scriptSource"`
	Voice          string   `json:"voiceRef"`
	Pace           string   `json:"pace"`
	Gaps           []string `json:"scriptGaps"`
	Scenes         []Scene  `json:"scenes"`
	Final          *Final   `json:"latestFinal"`
	RecordingReady bool     `json:"recordingReady"`
	UpdatedAt      string   `json:"updatedAt"`
}

type Run struct {
	ID        string `json:"id"`
	ProjectID string `json:"projectId"`
	State     string `json:"state"`
	Sequence  int64  `json:"sequence"`
	Stage     string `json:"stage"`
	Error     *struct {
		Message string `json:"message"`
	} `json:"error"`
}

func (r Ref) valid() bool {
	return r.Kind == "sandbox" && sandboxID.MatchString(r.ID) ||
		r.Kind == "project" && profileID.MatchString(r.ID)
}

func (a Artifact) valid(kind string) bool {
	return a.Kind == kind && mediaID.MatchString(a.ID) && strings.HasPrefix(a.ID, kind+"-") &&
		a.Size > 0 && a.Duration >= 0
}

func (r Run) cancellable() bool {
	return r.State == "queued" || r.State == "running"
}

func (r Run) valid() bool {
	states := []string{"queued", "running", "cancelling", "awaiting_review",
		"succeeded", "failed", "cancelled", "interrupted"}
	return objectID.MatchString(r.ID) && objectID.MatchString(r.ProjectID) && slices.Contains(states, r.State)
}

// Длина поля ограничена в единицах UTF-16, как в общем контракте и в QML.
// Отдельно проверяем обе части адреса. Номер задачи не служит адресом записи.
func (f Form) valid() bool {
	if strings.TrimSpace(f.Title) == "" || len(utf16.Encode([]rune(f.Note))) > 2000 {
		return false
	}
	if f.TaskID != "" && !taskID.MatchString(f.TaskID) || f.Target != nil && !f.Target.valid() {
		return false
	}
	if f.VoiceRef != "" && !voiceID.MatchString(f.VoiceRef) {
		return false
	}
	return slices.Contains([]string{"", "slowest", "slow", "normal", "fast", "fastest"}, f.Pace)
}

// Проверяем команды до сети и до автономного примера. Даже демонстрационная
// форма не принимает произвольный путь, чужой формат цели или дробную редакцию.
func (q Query) valid() bool {
	owned := objectID.MatchString(q.ID) && q.Revision > 0 && q.Revision <= 1<<53-1

	switch q.Kind {
	case "list", "voices":
		return true
	case "open":
		return objectID.MatchString(q.ID)
	case "frame":
		return objectID.MatchString(q.ID) && mediaID.MatchString(q.ArtifactID) &&
			strings.HasPrefix(q.ArtifactID, "frame-")
	case "save", "prepare":
		return q.Form != nil && q.Form.valid() && (owned || q.ID == "" && q.Revision == 0) &&
			(q.Kind != "prepare" || q.Form.Target != nil)
	case "attach":
		return owned && audio.ValidTake(q.TakeID) && sceneID.MatchString(q.SceneID)
	case "scene":
		return owned && q.Edit != nil && sceneID.MatchString(q.Edit.ID) &&
			strings.TrimSpace(q.Edit.Title) != "" && strings.TrimSpace(q.Edit.Narration) != ""
	case "build":
		return owned
	case "poll", "cancel":
		return objectID.MatchString(q.ID) && objectID.MatchString(q.RunID)
	}
	return false
}
