package pipeline

type Metadata struct {
	At      string   `json:"at"`
	Dur     *int64   `json:"dur"`
	Denials *int64   `json:"denials"`
	Fails   int      `json:"fails"`
	Tokens  *int64   `json:"tokens"`
	Fanout  *int     `json:"fanout"`
	Comment string   `json:"comment"`
	Verdict *Verdict `json:"verdict"`
	Runner  *Runner  `json:"runner"`
}

type Verdict struct {
	Owner    string    `json:"owner"`
	Findings []Finding `json:"findings"`
	Omitted  int       `json:"omitted"`
	Reviewed []string  `json:"reviewed"`
	Outcome  string    `json:"outcome"`
}

type Finding struct {
	Anchor   string `json:"anchor"`
	Severity string `json:"severity"`
	Summary  string `json:"summary"`
}

type Runner struct {
	Stage    string                  `json:"stage"`
	Primary  string                  `json:"primary"`
	Actual   string                  `json:"actual"`
	Model    string                  `json:"model"`
	Speed    string                  `json:"speed,omitempty"`
	Models   map[string]*modelPolicy `json:"models,omitempty"`
	Switched bool                    `json:"switched"`
	Chain    []string                `json:"chain"`
	Reason   string                  `json:"reason"`
	Attempts []Run                   `json:"attempts"`
}

// Граф приносит уже выбранные параметры отдельно от факта запуска.
// Для подписи будущего узла не требуется чтение каталога исполнителя.
type modelPolicy struct {
	Label   string `json:"label,omitempty"`
	Exact   string `json:"exact,omitempty"`
	Family  string `json:"family,omitempty"`
	Version string `json:"version,omitempty"`
	Speed   string `json:"speed,omitempty"`
}

type Run struct {
	ID     string  `json:"id"`
	Epoch  *int64  `json:"epoch"`
	Runner string  `json:"runner"`
	Model  string  `json:"model"`
	Effort *string `json:"effort"`
	Result string  `json:"result"`
	Reason string  `json:"reason"`
	RC     *int    `json:"rc"`
}

type History struct {
	ConversationID string `json:"conversationId"`
	State          string `json:"state"`
	Automatic      bool   `json:"automatic"`
	Identity       struct {
		Node string `json:"node"`
		Stop string `json:"stop"`
	} `json:"identity"`
}

type Record struct {
	Node    string `json:"node"`
	At      string `json:"at"`
	Verdict string `json:"verdict"`
	Card    struct {
		What  string `json:"what"`
		Why   string `json:"why"`
		Proof string `json:"proof"`
		Risk  string `json:"risk"`
	} `json:"card"`
}
