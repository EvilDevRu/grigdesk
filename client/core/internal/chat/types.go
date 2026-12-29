// Package chat описывает разговор, его рабочую область и доступные модели.
// Типы передаются между сценариями пользователя и адаптерами без зависимости от Qt.
package chat

import (
	"encoding/json"

	"grigdesk.local/tools/client/core/internal/directory"
)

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
	BoardTask *directory.BoardTask `json:"boardTask,omitempty"`
	ModelRef  ModelRef             `json:"modelRef"`
	Mode      string               `json:"mode"`
	Effort    string               `json:"effort"`
	Speed     string               `json:"speed"`
	TaskID    any                  `json:"taskId"`
	Workdir   Workdir              `json:"workdir"`
}

type Head struct {
	CommandCatalog *directory.CommandCatalog `json:"commandCatalog,omitempty"`

	Interrupted   bool   `json:"interrupted"`
	HasSession    bool   `json:"hasSession"`
	ContextMetric string `json:"contextMetric"`
	Estimate      bool   `json:"contextIsEstimate"`
	Options
	Archived          bool   `json:"archived"`
	Pinned            bool   `json:"pinned"`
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
	Updated           int64  `json:"updatedAt"`
	Unread            bool   `json:"unread"`
}

type Attachment struct {
	Name string `json:"name"`
	File string `json:"file,omitempty"`
}

type Step struct {
	Kind           string          `json:"k"`
	Label          string          `json:"label"`
	ReasonCode     string          `json:"reasonCode"`
	ID             string          `json:"id"`
	Name           string          `json:"name"`
	Title          string          `json:"title"`
	Command        string          `json:"command,omitempty"`
	Lang           string          `json:"lang,omitempty"`
	Sub            string          `json:"sub"`
	ImagePath      string          `json:"imagePath,omitempty"`
	Model          json.RawMessage `json:"model,omitempty"`
	Text           string          `json:"text"`
	Files          json.RawMessage `json:"files,omitempty"`
	Changes        json.RawMessage `json:"changes,omitempty"`
	Diff           json.RawMessage `json:"diff,omitempty"`
	At             int64           `json:"at"`
	OK             *bool           `json:"ok"`
	ExitCode       *int            `json:"exitCode"`
	Truncated      bool            `json:"truncated"`
	Dropped        int             `json:"dropped"`
	OmittedChanges int             `json:"omittedChanges"`
}

type Message struct {
	ServerCanonical bool `json:"serverCanonical,omitempty"`

	InterruptedBy string       `json:"interruptedBy,omitempty"`
	Steps         []Step       `json:"steps,omitempty"`
	Attachments   []Attachment `json:"attachments,omitempty"`
	TurnID        string       `json:"turnId,omitempty"`
	Delivery      string       `json:"delivery,omitempty"`
	Role          string       `json:"role"`
	Text          string       `json:"text"`
	SentAt        int64        `json:"sentAt"`
	At            int64        `json:"at"`
	StartedAt     int64        `json:"startedAt"`
	Kind          string       `json:"kind"`
	RunID         string       `json:"runId"`
	MessageID     string       `json:"messageId"`
	ParentTurn    string       `json:"parentTurnId"`
	BlockID       string       `json:"assistantMessageId"`
	FinalID       string       `json:"finalAssistantMessageId"`
	Model         string       `json:"model"`
	ModelRef      *ModelRef    `json:"modelRef"`
	ActualModel   string       `json:"actualModel"`
	Stopped       bool         `json:"stopped"`
}
