// Package db объединяет сессионные команды панели баз данных.
// Профили, ходы и результаты не хранятся в глобальном состоянии чата.
package db

// Query разбирается после выбора модуля. В запрос HTTP попадают только
// явно перечисленные поля конкретной операции, никогда весь объект формы.
type Query struct {
	Kind        string
	ID          string
	SessionID   string
	Tunnel      string
	Password    string
	Profile     Profile
	ChatKey     string
	RunID       string
	Duration    string
	Scope       string
	Generation  int
	Phase       string
	Allow       bool
	Fields      []string
	Text        string
	Browse      string
	Where       string
	Limit       int
	Offset      int
	Params      []*string
	SourceID    string
	Index       int
	Field       string
	Value       *string
	Mode        string
	URL         string
	Version     string
	ReviewToken string
}

type Profile struct {
	ID        string `json:"id,omitempty"`
	Label     string `json:"label"`
	ProjectID string `json:"projectId"`
	Engine    string `json:"engine"`
	Host      string `json:"host"`
	Port      int    `json:"port"`
	Database  string `json:"database"`
	User      string `json:"user"`
	Role      string `json:"role"`
	Prod      bool   `json:"prod"`
	Via       string `json:"via"`
}

type capabilities struct {
	Schema      bool     `json:"schema"`
	Browse      string   `json:"browse"`
	DefaultPort int      `json:"defaultPort"`
	SSH         *bool    `json:"ssh,omitempty"`
	Probe       bool     `json:"probe,omitempty"`
	Metadata    []string `json:"metadata,omitempty"`
	EditCell    bool     `json:"editCell,omitempty"`
}

type engine struct {
	ID           string       `json:"id"`
	Label        string       `json:"label"`
	Capabilities capabilities `json:"capabilities"`
	External     bool         `json:"external"`
	Version      string       `json:"version,omitempty"`
	Restart      bool         `json:"restart,omitempty"`
}

type grant struct {
	Scope     string `json:"scope,omitempty"`
	ChatKey   string `json:"chatKey"`
	Title     string `json:"title"`
	Duration  string `json:"duration"`
	ExpiresAt int64  `json:"expiresAt"`
}

type session struct {
	ID             string `json:"id"`
	ProfileID      string `json:"profileId"`
	ProjectID      string `json:"projectId"`
	Label          string `json:"label"`
	Engine         string `json:"engine"`
	Role           string `json:"role"`
	Via            string `json:"via"`
	SSHSessionID   string `json:"sshSessionId"`
	Prod           bool   `json:"prod"`
	ReadOnlyActive bool   `json:"readOnlyActive"`
	Generation     int    `json:"generation"`
	AgentAllowed   bool   `json:"agentAllowed"`
	ChatAccess     *grant `json:"chatAccess,omitempty"`
}

type ssh struct {
	ID           string `json:"id"`
	ProjectID    string `json:"projectId"`
	Label        string `json:"label"`
	Role         string `json:"role"`
	Host         string `json:"host"`
	Port         int    `json:"port"`
	User         string `json:"user"`
	AgentAllowed bool   `json:"agentAllowed"`
}

type hostKey struct {
	Algorithm   string `json:"algorithm"`
	Fingerprint string `json:"fingerprint"`
	Host        string `json:"host"`
	Port        int    `json:"port"`
}

type probe struct {
	Status      string   `json:"status"`
	ChallengeID string   `json:"challengeId"`
	Current     hostKey  `json:"current"`
	Previous    *hostKey `json:"previous,omitempty"`
}

type target struct {
	ChatKey string `json:"chatKey"`
	Title   string `json:"title"`
	RunID   string `json:"runId"`
}

type question struct {
	PID       string `json:"pid"`
	SessionID string `json:"sessionId"`
	ChatKey   string `json:"chatKey"`
	Phase     string `json:"phase"`
}

type request struct {
	question
	Query   string   `json:"query"`
	Params  []string `json:"params"`
	Preview *grid    `json:"preview,omitempty"`
}

type editPlan struct {
	Text   string    `json:"text"`
	Params []*string `json:"params"`
}

// В QML нет произвольного JSON API. Формы не видят соединения драйверов,
// секреты, внутренние записи очереди и полные метаданные установщика.
type Reply struct {
	ScopedGrants bool       `json:"scopedGrants,omitempty"`
	Error        string     `json:"error,omitempty"`
	Message      string     `json:"message,omitempty"`
	ID           string     `json:"id,omitempty"`
	Engines      []engine   `json:"engines,omitempty"`
	Broken       []string   `json:"broken,omitempty"`
	Profiles     []Profile  `json:"profiles,omitempty"`
	Sessions     []session  `json:"sessions,omitempty"`
	Targets      []target   `json:"targets,omitempty"`
	Waiting      []question `json:"waiting,omitempty"`
	Detail       *request   `json:"detail,omitempty"`
	Connections  []ssh      `json:"connections,omitempty"`
	Tunnels      []ssh      `json:"tunnels,omitempty"`
	Probe        *probe     `json:"probe,omitempty"`
	Result       *grid      `json:"result,omitempty"`
	Objects      []string   `json:"objects,omitempty"`
	Views        []string   `json:"views,omitempty"`
	Database     string     `json:"database,omitempty"`
	ElapsedMs    int64      `json:"elapsedMs,omitempty"`
	PreviewText  string     `json:"previewText,omitempty"`
	Plan         *editPlan  `json:"plan,omitempty"`
	Job          *job       `json:"job,omitempty"`
	State        string     `json:"state,omitempty"`
	ReviewError  string     `json:"reviewError,omitempty"`
}
