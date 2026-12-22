package submit

import (
	"context"
	"strings"
	"testing"

	"grigdesk.local/tools/client/core/internal/chat"
)

type fakeTarget struct {
	calls   []string
	preview chat.Preview
	started chat.Message
	key     string
	ack     Ack
	failure string
}

func (f *fakeTarget) Preview(context.Context) (chat.Preview, string) {
	f.calls = append(f.calls, "preview")
	return f.preview, ""
}

func (f *fakeTarget) Upload(_ context.Context, path string) (chat.Attachment, string) {
	f.calls = append(f.calls, path)
	if path == "bad" {
		return chat.Attachment{}, "badFile"
	}
	return chat.Attachment{File: "stored/" + path}, ""
}

func (f *fakeTarget) Start(_ context.Context, key string, message chat.Message) (Ack, string) {
	f.calls = append(f.calls, "start")
	f.key, f.started = key, message
	return f.ack, f.failure
}

func example() (Request, *fakeTarget) {
	r := Request{
		Head: chat.Head{ID: "first", Revision: 7}, Revision: 7, TurnID: "turn", SentAt: 29,
		Draft: chat.Draft{Text: "hi", Files: []string{"a", "b"}},
	}
	r.Head.ModelRef = chat.ModelRef{Provider: "agent", Model: "model"}
	return r, &fakeTarget{
		preview: chat.Preview{WorkspaceKey: "workspace", Transfer: "resume", Revision: 7},
		ack:     Ack{Accepted: true, TurnID: r.TurnID},
	}
}

// Сбой на любом шаге до запуска обрывает цепочку немедленно.
// Версия папки проверяется ещё до загрузки файлов.
func TestSendGuards(t *testing.T) {
	for _, test := range []struct {
		name, reason, calls string
		setup               func(*Request, *fakeTarget)
	}{
		{"empty", "invalid", "", func(r *Request, _ *fakeTarget) {
			r.Draft = chat.Draft{}
		}},
		{"archived", "expired", "", func(r *Request, _ *fakeTarget) {
			r.Head.Archived = true
		}},
		{"revision", "expired", "", func(r *Request, _ *fakeTarget) {
			r.Revision++
		}},
		{"model", "noModel", "", func(r *Request, _ *fakeTarget) {
			r.Head.ModelRef.Provider = ""
		}},
		{"task", "invalid", "", func(r *Request, _ *fakeTarget) {
			r.Head.TaskID = "9/other"
		}},
		{"workspace", "expired", "preview", func(_ *Request, f *fakeTarget) {
			f.preview.Revision++
		}},
		{"reset", "transfer", "preview", func(_ *Request, f *fakeTarget) {
			f.preview.Transfer = "reset"
		}},
		{"attachment", "badFile", "preview a bad", func(r *Request, _ *fakeTarget) {
			r.Draft.Files[1] = "bad"
		}},
	} {
		t.Run(test.name, func(t *testing.T) {
			r, f := example()
			test.setup(&r, f)
			result := Send(t.Context(), f, r)
			if result != (Result{Error: test.reason}) || strings.Join(f.calls, " ") != test.calls {
				t.Fatal(result, f.calls)
			}
		})
	}
}

// При неоднозначном ответе опрашиваем тот же ход. Явный отказ
// сохраняет черновик и не создаёт ложного подтверждения записи.
func TestSendOutcome(t *testing.T) {
	r, target := example()
	target.ack.State = "queued"
	if got := Send(t.Context(), target, r); got != (Result{TurnID: "turn", State: "queued"}) {
		t.Fatal(got)
	}

	for _, test := range []struct {
		failure, ackID string
		want           Result
	}{
		{"", "turn", Result{TurnID: "turn", State: "running"}},
		{"offline", "", Result{TurnID: "turn", State: "checking"}},
		{"invalid", "", Result{TurnID: "turn", State: "checking"}},
		{"rejected", "", Result{Error: "rejected"}},
		{"", "another", Result{TurnID: "turn", State: "checking"}},
	} {
		r, f := example()
		f.ack.TurnID, f.failure = test.ackID, test.failure
		result := Send(t.Context(), f, r)
		if result != test.want || strings.Join(f.calls, " ") != "preview a b start" {
			t.Fatal(result, f.calls)
		}
		if f.key != f.preview.WorkspaceKey ||
			f.started.TurnID != r.TurnID || f.started.SentAt != r.SentAt || len(f.started.Attachments) != 2 ||
			f.started.Attachments[1].File != "stored/b" {
			t.Fatal(f)
		}
	}
}
