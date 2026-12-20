// Package chat описывает разговор, его рабочую область и доступные модели.
// Типы передаются между сценариями пользователя и адаптерами без зависимости от Qt.
package chat

import "encoding/json"

type ModelRef struct {
	Provider string `json:"provider"`
	Model    string `json:"model"`
}

type Workdir struct {
	Kind      string `json:"kind"`
	ProjectID string `json:"projectId,omitempty"`
	RepoKey   string `json:"repoKey,omitempty"`
	Path      string `json:"path,omitempty"`
	Worktree  string `json:"worktreePath,omitempty"`
}

type Options struct {
	ModelRef ModelRef `json:"modelRef"`
	Mode     string   `json:"mode"`
	Effort   string   `json:"effort"`
	Speed    string   `json:"speed"`
	TaskID   any      `json:"taskId"`
	Workdir  Workdir  `json:"workdir"`
}

type Head struct {
	HasSession    bool   `json:"hasSession"`
	ContextMetric string `json:"contextMetric"`
	Estimate      bool   `json:"contextIsEstimate"`
	Options
	Archived          bool   `json:"archived"`
	Pinned            bool   `json:"pinned"`
	HasDraft          bool   `json:"hasDraft"`
	Revision          int64  `json:"revision"`
	ContextTokens     int64  `json:"contextTokens"`
	ContextWindow     int64  `json:"contextWindow"`
	TotalInputTokens  int64  `json:"totalInputTokens"`
	TotalOutputTokens int64  `json:"totalOutputTokens"`
	ID                string `json:"id"`
	Title             string `json:"title"`
	Model             string `json:"model"`
	Project           string `json:"catalogProjectId"`
	Preview           string `json:"previewSource"`
	Snippet           string `json:"snippetSource,omitempty"`
	Updated           int64  `json:"updatedAt"`
	Unread            bool   `json:"unread"`
}

type Attachment struct {
	Name string `json:"name"`
	File string `json:"file,omitempty"`
}

type Step struct {
	Kind  string          `json:"k"`
	Name  string          `json:"name"`
	Text  string          `json:"text"`
	Files json.RawMessage `json:"files,omitempty"`
}

type Message struct {
	Changed     string       `json:"changed"`
	Steps       []Step       `json:"steps,omitempty"`
	Tools       string       `json:"tools"`
	Attachments []Attachment `json:"attachments,omitempty"`
	Files       string       `json:"files"`
	Effort      string       `json:"effort"`
	TurnID      string       `json:"turnId,omitempty"`
	Delivery    string       `json:"delivery,omitempty"`
	ActualModel string       `json:"actualModel"`
	Role        string       `json:"role"`
	Text        string       `json:"text"`
	SentAt      int64        `json:"sentAt"`
}
