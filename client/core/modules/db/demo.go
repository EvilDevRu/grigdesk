package db

import (
	"encoding/json"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Демо работает только в памяти и не исполняет введённый SQL.
// Состояние разделяется между панелью и очередью фонового наблюдения.
type demoState struct {
	sync.Mutex
	profiles []Profile
	sessions []session
	tunnels  []ssh
	pending  []request
	queries  map[string]string
	counter  int
}

var demo = demoState{
	profiles: []Profile{
		{
			ID:        "shop",
			Label:     "shop",
			ProjectID: "atlas",
			Engine:    "mysql",
			Host:      "db.internal",
			Port:      3306,
			Database:  "shop",
			User:      "shop_reader",
			Role:      "read",
			Prod:      true,
			Via:       "ssh",
		},
		{
			ID:        "events",
			Label:     "events",
			ProjectID: "north",
			Engine:    "clickhouse",
			Host:      "localhost",
			Port:      8123,
			Database:  "events",
			User:      "reader",
			Role:      "read",
			Via:       "direct",
		},
	},
	tunnels: []ssh{demoTunnel("ssh1")},
	queries: map[string]string{},
}

// Виртуальный сервер привязан к одному проекту. Повторный вход
// создаёт ещё одну живую сессию под отдельным идентификатором.
func demoTunnel(id string) ssh {
	return ssh{
		ID:        id,
		ProjectID: "atlas",
		Label:     "bastion",
		Role:      "prod",
		Host:      "192.0.2.10",
		Port:      22,
		User:      "user",
	}
}

// Драйверы примера объявляют те же возможности просмотра, что и на сервере.
// Порты и способы чтения выбираются общими элементами формы.
func demoEngines() []engine {
	return []engine{
		{
			ID:    "mysql",
			Label: "MySQL",
			Capabilities: capabilities{
				Schema:      true,
				Browse:      "tables",
				Metadata:    []string{"objects", "columns", "indexes", "relations", "ddl"},
				Probe:       true,
				DefaultPort: 3306,
			},
		},
		{
			ID:    "clickhouse",
			Label: "ClickHouse",
			Capabilities: capabilities{
				Schema:      true,
				Browse:      "tables",
				Metadata:    []string{"objects", "columns", "indexes", "ddl"},
				Probe:       true,
				DefaultPort: 8123,
			},
		},
		{
			ID:    "redis",
			Label: "Redis",
			Capabilities: capabilities{
				Schema:      true,
				Browse:      "keys",
				DefaultPort: 6379,
				Probe:       true,
			},
		},
	}
}

func (d *demoState) next() string {
	d.counter++
	return "demo" + strconv.Itoa(d.counter)
}

// Данные витрины проходят декодер настоящего ответа. Ошибку константы
// обнаружит тест, а пользователь не увидит неверную таблицу.
func sampleGrid(data string) *grid {
	var g grid
	if json.Unmarshal([]byte(data), &g) != nil {
		panic("Некорректный пример таблицы")
	}
	return &g
}

// Одинаковые поля используются для DESCRIBE и подробных свойств.
// Состав совпадает с демонстрационной выборкой и первичным ключом.
func demoColumns(text string) *grid {
	switch {
	case strings.Contains(text, "cache"):
		return sampleGrid(`{"rows":[
			{"Field":"key","Type":"varchar(80)","Key":"PRI"},
			{"Field":"value","Type":"text","Key":""},
			{"Field":"expiration","Type":"bigint","Key":"MUL"}
		],"totalRows":3}`)
	case strings.Contains(text, "orders") || strings.Contains(text, "reports"):
		return sampleGrid(`{"rows":[
			{"Field":"id","Type":"bigint","Key":"PRI"},
			{"Field":"status","Type":"varchar(20)","Key":""}
		],"totalRows":2}`)
	}
	return sampleGrid(`{"rows":[
		{"Field":"id","Type":"bigint","Key":"PRI"},
		{"Field":"order_id","Type":"bigint","Key":"MUL"},
		{"Field":"http_code","Type":"smallint","Key":""},
		{"Field":"sent_at","Type":"datetime","Key":""}
	],"totalRows":4}`)
}

// Набор фиксированных ответов позволяет пройти тот же путь от схемы до
// отдельной строки на обеих платформах, не обращаясь к серверу.
func sampleRows(text string) *grid {
	switch {
	case strings.HasPrefix(text, "DESCRIBE"):
		return demoColumns(text)
	case strings.HasPrefix(text, "TYPE"):
		return sampleGrid(`{"rows":[{"value":"string"}],"totalRows":1}`)
	case strings.HasPrefix(text, "GET"):
		return sampleGrid(`{"rows":[{"value":"8452"}],"totalRows":1}`)
	case strings.Contains(text, "cache"):
		return sampleGrid(`{"rows":[
			{"key":"report:704:positions","value":{"region":"Москва","rows":2045},"expiration":1798627200},
			{"key":"report:318:summary","value":"i:144;","expiration":1798627027},
			{"key":"report:552:sources","value":null,"expiration":1798626854},
			{"key":"report:126:visibility","value":{"region":"Самара","rows":2065},"expiration":1798626681}
		],"totalRows":4}`)
	case strings.Contains(text, "orders") || strings.Contains(text, "reports"):
		return sampleGrid(`{"rows":[{"id":8452,"status":"paid"},{"id":8451,"status":"new"}],"totalRows":2}`)
	default:
		return sampleGrid(`{"rows":[
            {"id":9185,"order_id":8452,"http_code":200,"sent_at":"14:32:36"},
            {"id":9184,"order_id":8452,"http_code":504,"sent_at":"14:32:06"},
            {"id":9183,"order_id":8451,"http_code":200,"sent_at":"14:29:55"},
            {"id":9182,"order_id":8450,"http_code":200,"sent_at":"14:27:19"},
            {"id":9181,"order_id":8448,"http_code":502,"sent_at":"14:24:52"}
        ],"totalRows":5}`)
	}
}

// Демо использует ту же форму результата для связей и свойств.
// Запросы к серверу здесь не выполняются, даже если сеть доступна.
func demoMetadata(q Query) Reply {
	columns := demoColumns(q.Text)
	switch q.Mode {
	case "columns":
		columns.Fields = []string{"name", "type", "keyType"}
		return Reply{Result: columns}
	case "relations":
		if q.Text == "orders" || q.Text == "webhook_deliveries" {
			return Reply{Result: sampleGrid(`{"rows":[{
				"sourceTable":"webhook_deliveries","sourceColumn":"order_id",
				"targetTable":"orders","targetColumn":"id","name":"fk_order"
			}],"totalRows":1}`)}
		}
		return Reply{Result: sampleGrid(`{"rows":[],"totalRows":0}`)}
	case "indexes":
		if q.Text == "reports" {
			return Reply{Result: sampleGrid(`{"rows":[],"totalRows":0}`)}
		}
		indexes := &grid{Fields: []string{"name", "columnName", "type"}}
		for _, row := range columns.Rows {
			key := *row[2]
			if key == "" {
				continue
			}
			name, kind := "PRIMARY", "BTREE"
			if key == "MUL" {
				name = "idx_" + *row[0]
			}
			indexes.Rows = append(indexes.Rows, []*string{&name, row[0], &kind})
		}
		return Reply{Result: indexes}
	case "ddl":
		var parts []string
		for _, row := range columns.Rows {
			field := "`" + *row[0] + "` " + *row[1]
			if *row[2] == "PRI" {
				field += " PRIMARY KEY"
			}
			parts = append(parts, field)
		}
		value := "CREATE TABLE " + q.Text + " (\n  " + strings.Join(parts, ",\n  ") + "\n)"
		if q.Text == "reports" {
			value = "CREATE VIEW reports AS SELECT id, status FROM orders"
		}
		return Reply{Result: &grid{
			Fields: []string{"ddl"},
			Rows:   [][]*string{{&value}},
		}}
	}
	return Reply{Error: "dbMetadataUnavailable"}
}

// Изменение доступа переиздаёт снимок. Вышедшая из блокировки горутина
// маршалит только неизменяемые значения даже при одновременном опросе.
func (d *demoState) handle(q Query) Reply {
	d.Lock()
	defer d.Unlock()

	now := time.Now().UnixMilli()
	for i := range d.sessions {
		s := &d.sessions[i]
		if g := s.ChatAccess; g != nil && g.ExpiresAt > 0 && g.ExpiresAt <= now {
			s.AgentAllowed = false
			s.ChatAccess = nil
			s.Generation++
		}
	}
	d.clean()

	switch q.Kind {
	case "list":
		return Reply{
			Profiles: slices.Clone(d.profiles),
			Engines:  demoEngines(),
		}
	case "watch":
		result := Reply{
			Sessions:     slices.Clone(d.sessions),
			ScopedGrants: true,
		}
		for _, item := range d.pending {
			result.Waiting = append(result.Waiting, item.question)
		}
		return result
	case "inspect":
		for _, item := range d.pending {
			if item.PID == q.ID && item.SessionID == q.SessionID && item.ChatKey == q.ChatKey &&
				item.Phase == q.Phase {
				return Reply{Detail: &item}
			}
		}
		return Reply{Error: "dbExpired"}
	case "ssh":
		return Reply{
			Tunnels:     slices.Clone(d.tunnels),
			Connections: []ssh{demoTunnel("server1")},
		}
	case "probe":
		return Reply{Probe: &probe{
			Status:      "unknown",
			ChallengeID: "challenge",
			Current: hostKey{
				Host:        "192.0.2.10",
				Port:        22,
				Algorithm:   "ed25519",
				Fingerprint: "SHA256:DEMO",
			},
		}}
	case "trust", "currentJob":
		return Reply{}
	case "openSSH":
		id := d.next()
		d.tunnels = append(d.tunnels, demoTunnel(id))
		return Reply{ID: id}
	case "closeSSH":
		d.tunnels = slices.DeleteFunc(d.tunnels, func(t ssh) bool { return t.ID == q.ID })
		d.sessions = slices.DeleteFunc(d.sessions, func(s session) bool { return s.SSHSessionID == q.ID })
		d.clean()
		return Reply{}
	case "metadata":
		return demoMetadata(q)
	case "testDB":
		return Reply{State: "database"}
	case "testTunnel":
		return Reply{State: "tunnel"}
	case "open", "save", "remove":
		return d.profile(q)
	case "query":
		id := d.next()
		d.queries[id] = q.Text
		return Reply{
			ID:    id,
			State: "running",
		}
	case "poll":
		text := d.queries[q.ID]
		delete(d.queries, q.ID)
		return Reply{
			State:  "done",
			Result: sampleRows(text),
		}
	case "cancel":
		delete(d.queries, q.ID)
		return Reply{State: "cancelled"}
	case "schema":
		if q.Browse == "keys" {
			return Reply{Objects: []string{"orders:latest", "orders:today"}}
		}
		return Reply{
			Objects: []string{"webhook_deliveries", "orders", "customers", "invoices", "refunds", "cache", "reports"},
			Views:   []string{"reports"},
		}
	case "answer":
		return d.answer(q)
	case "install", "apply", "job", "cancelJob":
		return Reply{Error: "unavailable"}
	}
	return d.access(q)
}

// Новый вход, как и на сервере, всегда начинается с выключенным допуском.
// При удалении профиля закрываются и ранее открытые по нему вкладки.
func (d *demoState) profile(q Query) Reply {
	if q.Kind == "remove" {
		d.profiles = slices.DeleteFunc(d.profiles, func(p Profile) bool { return p.ID == q.ID })
		d.sessions = slices.DeleteFunc(d.sessions, func(s session) bool { return s.ProfileID == q.ID })
		d.clean()
		return Reply{}
	}
	for i, p := range d.profiles {
		if q.Kind == "save" {
			if p.ID == q.Profile.ID {
				d.profiles[i] = q.Profile
				return Reply{ID: p.ID}
			}
			continue
		}
		if p.ID != q.ID {
			continue
		}
		tunnel := func(t ssh) bool { return t.ProjectID == p.ProjectID && t.ID == q.Tunnel }
		if p.Via == "ssh" && !slices.ContainsFunc(d.tunnels, tunnel) {
			return Reply{Error: "dbTunnelLost"}
		}
		id := d.next()
		d.sessions = append(d.sessions, session{
			ID:             id,
			ProfileID:      p.ID,
			ProjectID:      p.ProjectID,
			Engine:         p.Engine,
			Role:           p.Role,
			Via:            p.Via,
			Label:          p.Label,
			SSHSessionID:   q.Tunnel,
			Prod:           p.Prod,
			Generation:     1,
			ReadOnlyActive: p.Role == "read",
		})
		return Reply{ID: id}
	}
	if q.Kind == "save" {
		q.Profile.ID = d.next()
		d.profiles = append(d.profiles, q.Profile)
		return Reply{ID: q.Profile.ID}
	}
	return Reply{Error: "dbExpired"}
}

// После отключения БД или потери SSH ожидающие вопросы теряют получателя.
// Удаляем их до публикации следующего снимка.
func (d *demoState) clean() {
	d.pending = slices.DeleteFunc(d.pending, func(r request) bool {
		return !slices.ContainsFunc(d.sessions, func(s session) bool {
			return s.ID == r.SessionID && s.AgentAllowed
		})
	})
}

// Демо не создаёт настоящего хода в переписке. Отдельная команда показывает
// учебный запрос только по нажатию пользователя в открытой сессии.
func (d *demoState) access(q Query) Reply {
	index := slices.IndexFunc(d.sessions, func(s session) bool { return s.ID == q.ID })
	if index < 0 {
		return Reply{Error: "dbExpired"}
	}
	s := &d.sessions[index]
	recipient := target{
		ChatKey: s.ProjectID,
		Title:   "Подготовка релиза",
		RunID:   "demo_run",
	}
	if s.ProjectID != "atlas" {
		recipient.Title = "Проверка каталога"
	}
	switch q.Kind {
	case "close":
		d.sessions = slices.Delete(d.sessions, index, index+1)
	case "targets":
		return Reply{Targets: []target{recipient}}
	case "grant":
		if !s.ReadOnlyActive || q.ChatKey != recipient.ChatKey || q.Generation != s.Generation {
			return Reply{Error: "dbGrantUnavailable"}
		}
		for _, other := range d.sessions {
			if other.AgentAllowed && other.ProjectID == s.ProjectID &&
				other.Label == s.Label && other.Role == s.Role {
				return Reply{Error: "dbConflict"}
			}
		}
		value := &grant{
			Scope:    q.Scope,
			ChatKey:  q.ChatKey,
			Title:    recipient.Title,
			Duration: q.Duration,
		}
		if q.Duration == "15m" {
			value.ExpiresAt = time.Now().Add(15 * time.Minute).UnixMilli()
		}
		s.AgentAllowed = true
		s.ChatAccess = value
		s.Generation++
	case "scope":
		if s.ChatAccess == nil || q.ChatKey != s.ChatAccess.ChatKey || q.Generation != s.Generation {
			return Reply{Error: "dbGrantUnavailable"}
		}
		next := *s.ChatAccess
		next.Scope = q.Scope
		s.ChatAccess = &next
		s.Generation++
		d.pending = slices.DeleteFunc(d.pending, func(r request) bool { return r.SessionID == s.ID })
	case "revoke":
		s.AgentAllowed = false
		s.ChatAccess = nil
		s.Generation++
	case "example":
		if !s.AgentAllowed || s.ChatAccess == nil {
			return Reply{Error: "dbGrantUnavailable"}
		}
		item := request{
			question: question{
				PID:       d.next(),
				SessionID: q.ID,
				Phase:     "execute",
				ChatKey:   s.ChatAccess.ChatKey,
			},
			Query:  "SELECT order_id, http_code, sent_at FROM webhook_deliveries WHERE order_id = ?",
			Params: []string{"8452"},
		}
		if s.ChatAccess.Scope == "schema" {
			item.Query = "SHOW TABLES"
			item.Params = nil
		}
		d.pending = append(d.pending, item)
	}
	d.clean()
	return Reply{}
}

// Разовое решение меняет идентификатор. Повторный ответ на вопрос о чтении
// не может подтвердить отправку строк.
func (d *demoState) answer(q Query) Reply {
	index := slices.IndexFunc(d.pending, func(r request) bool { return r.PID == q.ID && q.Phase == r.Phase })
	if index < 0 {
		return Reply{Error: "dbExpired"}
	}
	if q.Allow && q.Phase == "execute" {
		r := &d.pending[index]
		r.PID = d.next()
		r.Phase = "release"
		if r.Query == "SHOW TABLES" {
			r.Preview = sampleGrid(`{"rows":[{"table":"orders"},{"table":"customers"}],"totalRows":2}`)
			return Reply{}
		}
		r.Preview = sampleGrid(`{"rows":[
            {"order_id":8452,"http_code":504,"sent_at":"14:32:06"},
            {"order_id":8452,"http_code":200,"sent_at":"14:32:36"}
        ],"totalRows":2}`)
	} else {
		d.pending = slices.Delete(d.pending, index, index+1)
	}
	return Reply{}
}
