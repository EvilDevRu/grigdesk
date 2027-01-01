// Package sound ведёт каталог голосов и библиотеку дублей текущей машины.
// Окно видит параметры записи, но не ключи облака или путь файла на сервере.
package sound

import (
	"slices"
	"strings"
	"time"
	"unicode/utf16"

	"grigdesk.local/tools/client/core/internal/audio"
)

type Query struct {
	Kind   string
	ID     string
	Speech *Speech
	Import *Import
	Saved  *bool
}

type Speech struct {
	Engine      string `json:"engine"`
	Voice       string `json:"voice"`
	Language    string `json:"language"`
	Pace        string `json:"pace"`
	Text        string `json:"text"`
	Instruction string `json:"instruction"`
}

type Import struct {
	ChatID string `json:"chatId"`
	File   string `json:"file"`
	Kind   string `json:"kind"`
}

type Voice struct {
	ID             string   `json:"id"`
	Name           string   `json:"name"`
	Languages      []string `json:"languages"`
	TrialLanguages []string `json:"trialLanguages,omitempty"`
}

type Profile struct {
	ID           string   `json:"id"`
	Ready        bool     `json:"ready"`
	Languages    []string `json:"languages"`
	Pace         bool     `json:"pace"`
	Stress       bool     `json:"stress"`
	Experimental bool     `json:"experimental"`
	Instruction  bool     `json:"instruction"`
	MaxChars     int      `json:"maxChars"`
	Voices       []Voice  `json:"voices"`
}

type Take struct {
	ID         string `json:"id"`
	Kind       string `json:"kind"`
	Title      string `json:"title"`
	CreatedAt  string `json:"createdAt"`
	Engine     string `json:"engine"`
	Voice      string `json:"voice"`
	Language   string `json:"language"`
	Pace       string `json:"pace"`
	Warning    bool   `json:"warning"`
	Saved      bool   `json:"saved"`
	DurationMS int    `json:"durationMs"`
	Size       int64  `json:"size"`
	Peaks      []int  `json:"peaks"`
}

type Page struct {
	Error     string    `json:"error,omitempty"`
	Profiles  []Profile `json:"profiles"`
	Preferred string    `json:"preferred,omitempty"`
	Takes     []Take    `json:"takes"`
	Selected  string    `json:"selected,omitempty"`
}

var engines = []string{"qwen-token", "qwen-studio", "piper", "silero"}
var paces = []string{"slowest", "slow", "normal", "fast", "fastest"}
var categories = []string{"speech", "effect", "music"}

func (s Speech) valid() bool {
	return slices.Contains(engines, s.Engine) && slices.Contains(paces, s.Pace) &&
		s.Voice != "" && len(s.Voice) < 256 && s.Language != "" && len(s.Language) <= 16 &&
		strings.TrimSpace(s.Text) != "" && len(utf16.Encode([]rune(s.Text))) <= 2000 &&
		len(utf16.Encode([]rune(s.Instruction))) <= 1200
}

// Готовый движок обязательно имеет доступных дикторов. Пустой каталог означает
// недоступный пакет, независимые действия с библиотекой остаются доступны.
func (p Page) validProfiles() bool {
	if p.Profiles == nil || !slices.Contains(engines, p.Preferred) {
		return false
	}

	seen := map[string]bool{}
	for _, profile := range p.Profiles {
		if !slices.Contains(engines, profile.ID) || seen[profile.ID] || profile.MaxChars <= 0 ||
			profile.MaxChars > 2000 || len(profile.Languages) == 0 || len(profile.Voices) > 5000 ||
			profile.Ready != (len(profile.Voices) > 0) {
			return false
		}
		seen[profile.ID] = true
		for _, voice := range profile.Voices {
			if voice.ID == "" || voice.Name == "" || len(voice.Languages) == 0 {
				return false
			}
		}
	}
	return true
}

// Разметку волны и карточку нельзя принимать раздельно. Защищаем размеры
// холста, длительность и выбор записи даже при несовместимом ответе сервера.
func (p Page) validTakes() bool {
	if p.Takes == nil || len(p.Takes) > 128 {
		return false
	}

	seen := map[string]bool{}
	for _, take := range p.Takes {
		if !audio.ValidTake(take.ID) || seen[take.ID] || !slices.Contains(categories, take.Kind) ||
			take.Title == "" || take.DurationMS < 1 || take.DurationMS > 300000 ||
			take.Size < 44 || take.Size > audio.MaxBytes || !audio.ValidPeaks(take.Peaks) ||
			take.Engine != "chat" && !slices.Contains(engines, take.Engine) {
			return false
		}
		if _, err := time.Parse(time.RFC3339, take.CreatedAt); err != nil {
			return false
		}
		seen[take.ID] = true
	}
	return p.Selected == "" || seen[p.Selected]
}
