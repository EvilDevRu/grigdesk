package db

import (
	"regexp"
	"strings"
)

var reviewDigest = regexp.MustCompile(`^[a-f0-9]{64}$`)

type source struct {
	URL string `json:"url"`
}

type preview struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	Version  string   `json:"version"`
	Warnings []string `json:"warnings"`
	Target   struct {
		SHA string `json:"sha"`
		Tag string `json:"tag"`
	} `json:"target"`
	Replaces struct {
		Kind    string `json:"kind"`
		Version string `json:"version"`
	} `json:"replaces"`
	Changes *struct {
		Sensitive []string `json:"sensitive"`
		Truncated bool     `json:"truncated"`
		Files     []struct {
			Path   string `json:"path"`
			Status string `json:"status"`
		} `json:"files"`
	} `json:"changes"`
}

type job struct {
	ID          string   `json:"id"`
	Source      source   `json:"source"`
	Preview     *preview `json:"preview,omitempty"`
	Status      string   `json:"status"`
	ReviewToken string   `json:"reviewToken,omitempty"`
	Error       *struct {
		Message string `json:"message"`
	} `json:"error,omitempty"`
}

// Проверку источника и версии выполняет общий установщик. Применение
// требует отдельного действия с токеном именно просмотренной карточки.
func (c client) driver(q Query) Reply {
	method, path := "GET", api+"engine-installs/jobs"
	var data body
	switch q.Kind {
	case "install":
		if strings.TrimSpace(q.URL) == "" {
			return Reply{Error: "invalid"}
		}
		method = "POST"
		data = body{"url": q.URL}
		if q.Version != "" {
			data["version"] = q.Version
		}
	case "currentJob":
		path += "/current"
	case "job":
		path += "/" + q.ID
	case "apply":
		if !reviewDigest.MatchString(q.ReviewToken) {
			return Reply{Error: "invalid"}
		}
		method, path = "POST", path+"/"+q.ID+"/apply"
		data = body{"reviewToken": q.ReviewToken}
	case "cancelJob":
		method, path = "POST", path+"/"+q.ID+"/cancel"
		data = body{}
	}
	var reply struct{ Job *job }
	var payload any
	if data != nil {
		payload = data
	}
	code := c.read(method, path, payload, &reply)
	if code == "" && reply.Job == nil && q.Kind != "currentJob" {
		return Reply{Error: "invalid"}
	}
	if job := reply.Job; job != nil && (!idPattern.MatchString(job.ID) || q.ID != "" && q.ID != job.ID) {
		return Reply{Error: "invalid"}
	}

	return Reply{
		Job:   reply.Job,
		Error: code,
	}
}
