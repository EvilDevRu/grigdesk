package routes

import (
	"slices"

	"grigdesk.local/tools/client/core/platform/api"
)

type Review struct {
	Profile      string `json:"profile"`
	Draft        string `json:"draft"`
	Revision     int64  `json:"revision"`
	Catalog      string `json:"catalog"`
	Source       Source `json:"source"`
	Capabilities string `json:"capabilities"`
}

type validation struct {
	DraftID          string
	DraftRevision    int64
	CapabilitiesHash string
	Issues           []Issue
}

type publication struct {
	State           string
	OperationID     string
	DraftID         string
	DraftRevision   int64
	FromCatalogHash string
	ToCatalogHash   string
	SourceRevision  int64
}

func (c client) draftURL() string {
	return c.base() + "/drafts/" + c.Draft
}

func (b Book) identity() Review {
	return Review{
		Profile:      b.Profile,
		Draft:        b.Draft.ID,
		Revision:     b.Draft.Revision,
		Catalog:      b.Current,
		Source:       b.Source,
		Capabilities: b.Capabilities,
	}
}

// Разрешение на публикацию относится ко всему показанному набору правок.
// Если черновик устарел, сообщаем об этом до попытки поменять current.
func (c client) validate(b *Book) Reply {
	rev := b.identity()
	if b.Draft.Base != b.Current || b.Draft.Source != b.Source.Revision {
		return Reply{Error: "routeStaleDraft"}
	}
	var report validation
	body := map[string]any{"expectedRevision": rev.Revision}
	reply := c.request(c.draftURL()+"/validate", body, &report)
	if reply.Error != "" {
		return reply
	}
	if report.DraftID != c.Draft || report.DraftRevision != rev.Revision ||
		report.CapabilitiesHash != rev.Capabilities || report.Issues == nil {
		return Reply{Error: "routeChanged"}
	}

	b.Issues = report.Issues
	if !digest.MatchString(rev.Capabilities) || slices.ContainsFunc(b.Issues, func(issue Issue) bool {
		return issue.Severity != "warning"
	}) {
		return Reply{Error: "routeCheckFailed"}
	}
	if len(b.Changes) > 0 {
		b.Review = &rev
	}
	return Reply{}
}

// Сверяем источник и его версию до и после проверки движком. Сервер
// повторит CAS под общим замком профиля в момент сохранения.
func (c client) publish() Reply {
	if !c.reviewed() || c.Operation != "" {
		return Reply{Error: "invalid"}
	}
	book, reply := c.readBook()
	if reply.Error != "" {
		return reply
	}
	if book.identity() != *c.Review {
		return Reply{Error: "routeChanged"}
	}
	if result := c.validate(book); result.Error != "" {
		return result
	}
	if book.Review == nil || *book.Review != *c.Review {
		return Reply{Error: "routeChanged"}
	}

	c.Operation = api.OperationID()
	payload := map[string]any{
		"operationId":            c.Operation,
		"expectedRevision":       c.Review.Revision,
		"expectedCatalogHash":    nil,
		"expectedSourceRevision": c.Review.Source.Revision,
	}
	if c.Review.Catalog != "" {
		payload["expectedCatalogHash"] = c.Review.Catalog
	}
	if c.Review.Source.Mode == "profile-script" {
		payload["sourceMode"] = "profile-script"
	}

	var receipt publication
	reply = c.request(c.draftURL()+"/publish", payload, &receipt)
	if reply.Error != "" && !slices.Contains([]string{"offline", "invalid", "oversized"}, reply.Error) {
		return reply
	}
	return c.accept(receipt)
}

func (c client) reviewed() bool {
	rev := c.Review
	return rev != nil && c.Draft != "" && rev.Draft == c.Draft && rev.Profile == c.Profile &&
		rev.Revision > 0 && (rev.Catalog == "" || digest.MatchString(rev.Catalog)) &&
		rev.Source.Revision >= 0 && (rev.Source.Mode == "profile-script" || rev.Source.Mode == "editor") &&
		digest.MatchString(rev.Capabilities)
}

// Отказ соединения может случиться уже после записи. Проверка результата
// запрашивает только сохранённую квитанцию той же операции без второго POST.
func (c client) receipt() Reply {
	if !c.reviewed() || !uuid.MatchString(c.Operation) {
		return Reply{Error: "invalid"}
	}

	var receipt publication
	reply := c.request(c.base()+"/publications/"+c.Operation, nil, &receipt)
	if reply.Error != "" {
		reply.Operation = c.Operation
		return reply
	}
	return c.accept(receipt)
}

func (c client) accept(p publication) Reply {
	if p.OperationID != c.Operation || p.DraftID != c.Draft || p.DraftRevision != c.Review.Revision ||
		p.FromCatalogHash != c.Review.Catalog || !digest.MatchString(p.ToCatalogHash) ||
		p.SourceRevision != c.Review.Source.Revision || p.State != "committed" && p.State != "aborted" {
		return Reply{Error: "routeUnknownSave", Operation: c.Operation}
	}
	if p.State == "aborted" {
		return Reply{Error: "routeAborted"}
	}
	return Reply{Result: "committed"}
}
