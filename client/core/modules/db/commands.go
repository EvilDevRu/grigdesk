package db

import "time"

// Список драйверов формирует сервер. Внешний пакет без записи установщика
// тоже есть в карте installs, но его значение равно null.
func (c client) catalog() Reply {
	var data struct {
		Engines  []engine
		Installs map[string]*struct {
			Version         string
			RestartRequired bool
		}
		Errors []struct{ ID string }
	}
	if code := c.read("GET", api+"engines", nil, &data); code != "" {
		return Reply{Error: code}
	}
	var profiles struct{ Profiles []Profile }
	if code := c.read("GET", api+"profiles", nil, &profiles); code != "" {
		return Reply{Error: code}
	}
	if data.Engines == nil || profiles.Profiles == nil {
		return Reply{Error: "invalid"}
	}
	for i, driver := range data.Engines {
		info, external := data.Installs[driver.ID]
		data.Engines[i].External = external
		if info != nil {
			data.Engines[i].Version = info.Version
			data.Engines[i].Restart = info.RestartRequired
		}
	}

	r := Reply{
		Engines:  data.Engines,
		Profiles: profiles.Profiles,
	}
	for _, issue := range data.Errors {
		r.Broken = append(r.Broken, issue.ID)
	}
	return r
}

// Сессии сверяются отдельно от профилей. Потеря туннеля сразу убирает
// соединение, отсутствие нового маршрута решений не блокирует консоль.
func (c client) watch() Reply {
	var live struct {
		Sessions     []session
		ScopedGrants bool
	}
	if code := c.read("GET", api+"sessions", nil, &live); code != "" {
		return Reply{Error: code}
	}
	if live.Sessions == nil {
		return Reply{Error: "invalid"}
	}
	result := Reply{
		Sessions:     live.Sessions,
		ScopedGrants: live.ScopedGrants,
	}
	for _, s := range live.Sessions {
		if s.AgentAllowed && s.ChatAccess != nil {
			var requests struct{ Waiting []question }
			result.ReviewError = c.read("GET", api+"requests", nil, &requests)
			result.Waiting = requests.Waiting
			break
		}
	}
	return result
}

// Проверка ключа и решение о доверии не получают пароль. Доступ к командам
// агента по SSH не меняется ни одной из команд модуля БД.
func (c client) sshCommand(q Query) Reply {
	var r Reply
	switch q.Kind {
	case "ssh":
		var live struct{ Sessions []ssh }
		var profiles struct{ Connections []ssh }
		if code := c.read("GET", sshAPI+"sessions", nil, &live); code != "" {
			return Reply{Error: code}
		}
		r.Error = c.read("GET", sshAPI+"connections", nil, &profiles)
		r.Connections = profiles.Connections
		r.Tunnels = live.Sessions
	case "probe":
		var checked probe
		path := sshAPI + "connections/" + q.ID + "/host-key/probe"
		r.Error = c.read("POST", path, body{}, &checked)
		r.Probe = &checked
	case "trust":
		r.Error = c.read("POST", sshAPI+"host-key/"+q.ID, body{"decision": q.Mode}, nil)
	case "closeSSH":
		r.Error = c.read("DELETE", sshAPI+"sessions/"+q.ID, nil, nil)
	}
	return r
}

// Полученный при POST идентификатор используется до конца запроса.
// Повторное чтение статуса не запускает SQL и не подменяет результат соседа.
func (c client) console(q Query) Reply {
	sessionPath := api + "sessions/" + q.ID
	queryPath := api + "queries/" + q.ID
	switch q.Kind {
	case "schema", "metadata":
		var data struct{ Schema *grid }
		var code string
		if q.Kind == "metadata" || q.Mode == "objects" {
			input := body{
				"part": q.Mode,
				"name": q.Text,
			}
			code = c.read("POST", sessionPath+"/metadata", input, &data)
		} else {
			code = c.read("GET", sessionPath+"/schema", nil, &data)
		}
		if code != "" {
			return Reply{Error: code}
		}
		if data.Schema == nil {
			return Reply{Error: "invalid"}
		}
		if q.Kind == "metadata" {
			return Reply{Result: data.Schema}
		}
		if q.Mode == "objects" {
			return data.Schema.catalog()
		}
		return Reply{
			Result:  data.Schema,
			Objects: data.Schema.objects(q.Browse),
		}
	case "previewCell":
		var data struct{ Plan *editPlan }
		input := body{
			"queryId": q.SourceID,
			"index":   q.Index,
			"field":   q.Field,
			"value":   q.Value,
		}
		if code := c.read("POST", sessionPath+"/cell-preview", input, &data); code != "" {
			return Reply{Error: code}
		}
		plan := data.Plan
		if plan == nil || plan.Text == "" || len(plan.Text) > 80000 ||
			len(plan.Params) < 3 || len(plan.Params) > 512 {
			return Reply{Error: "invalid"}
		}
		return Reply{Plan: plan}
	case "query":
		var data struct{ QueryID string }
		input := body{"text": q.Text}
		if len(q.Params) != 0 {
			input["params"] = q.Params
		}
		code := c.read("POST", sessionPath+"/query", input, &data)
		if code == "" && !idPattern.MatchString(data.QueryID) {
			code = "invalid"
		}
		return Reply{
			ID:    data.QueryID,
			State: "running",
			Error: code,
		}
	case "cancel":
		return Reply{Error: c.read("POST", queryPath+"/cancel", body{}, nil)}
	}
	var record struct {
		ID         string
		SessionID  string
		State      string
		Result     *grid
		StartedAt  string
		FinishedAt string
	}
	if code := c.read("GET", queryPath, nil, &record); code != "" {
		return Reply{Error: code}
	}
	if record.ID != q.ID || record.SessionID != q.SessionID {
		return Reply{Error: "invalid"}
	}
	switch record.State {
	case "running", "cancelled":
		return Reply{State: record.State}
	case "done":
		if record.Result != nil {
			start, startErr := time.Parse(time.RFC3339Nano, record.StartedAt)
			end, endErr := time.Parse(time.RFC3339Nano, record.FinishedAt)
			var elapsed int64
			if startErr == nil && endErr == nil && end.After(start) {
				elapsed = end.Sub(start).Milliseconds()
			}
			return Reply{
				State:     "done",
				Result:    record.Result,
				ElapsedMs: elapsed,
			}
		}
	case "error":
		r := Reply{Error: "dbQueryFailed"}
		if record.Result != nil {
			r.Message = record.Result.Message
		}
		return r
	}
	return Reply{Error: "invalid"}
}
