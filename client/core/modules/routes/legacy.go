package routes

import (
	"cmp"
	"encoding/json"
	"net/url"
	"slices"
	"strings"
)

// На сервере до появления компактной карты остаётся чтение по точному
// catalogHash. Один запрос графа на выбор, без передачи инструкций в QML.
func (c client) legacy() Reply {
	var rev struct{ Profile, CurrentCatalogHash string }
	reply := c.request(c.base()+"/revisions", nil, &rev)
	if reply.Error != "" {
		return reply
	}
	hash := rev.CurrentCatalogHash
	if rev.Profile != c.Profile || hash != "" && !digest.MatchString(hash) {
		return Reply{Error: "invalid"}
	}

	b := &Book{Profile: c.Profile, Current: hash, Rows: []Route{}, Legacy: true}
	if hash == "" {
		return Reply{Book: b}
	}
	var data struct {
		CatalogHash string
		Catalog     struct {
			Profile string
			Routes  map[string]string
		}
	}
	path := c.base() + "/catalog/" + hash
	if reply = c.request(path, nil, &data); reply.Error != "" {
		return reply
	}
	if data.CatalogHash != hash || data.Catalog.Profile != c.Profile || data.Catalog.Routes == nil {
		return Reply{Error: "invalid"}
	}

	for name, value := range data.Catalog.Routes {
		if !entityID.MatchString(name) || !digest.MatchString(value) {
			return Reply{Error: "invalid"}
		}
		b.Rows = append(b.Rows, Route{ID: name, Title: name})
	}
	slices.SortFunc(b.Rows, func(a, b Route) int {
		return strings.Compare(a.ID, b.ID)
	})
	index := slices.IndexFunc(b.Rows, func(row Route) bool {
		return row.ID == c.Route
	})
	if index < 0 {
		index = 0
	}

	if len(b.Rows) > 0 {
		route := &b.Rows[index]
		if result := c.oldGraph(path, route); result.Error != "" {
			return result
		}
	}
	return Reply{Book: b}
}

// В графе старого API pos — штатная змейка сервера. Пропускаем только
// служебную ветку среды, все переходы и старт сохраняем из проекции.
func (c client) oldGraph(path string, r *Route) Reply {
	var response struct {
		Graph struct {
			Route       string
			Pos         map[string][]float64
			Nodes       map[string][]json.RawMessage
			Keys        map[string]string
			Edges       [][]string
			Transitions []Transition
			Loop        *Loop
			NodeOrigins map[string]struct {
				Scope      string
				OriginID   string
				Executable bool
			}
		}
	}
	reply := c.request(path+"/graph?route="+url.QueryEscape(r.ID), nil, &response)
	if reply.Error != "" {
		return reply
	}

	g := response.Graph
	if g.Route != r.ID || g.Edges == nil || g.Pos == nil {
		return Reply{Error: "invalid"}
	}
	r.Transitions = g.Transitions
	r.Loop = g.Loop
	r.Edges = [][]string{}
	var rows []float64
	for id, point := range g.Pos {
		origin := g.NodeOrigins[id]
		if !origin.Executable {
			continue
		}
		tuple := g.Nodes[id]
		node := Step{ID: id, Origin: origin.OriginID, Scope: origin.Scope, Point: point, Key: g.Keys[id]}
		if len(point) != 2 || len(tuple) < 2 || json.Unmarshal(tuple[0], &node.Kind) != nil ||
			json.Unmarshal(tuple[1], &node.Label) != nil {
			return Reply{Error: "invalid"}
		}
		rows = append(rows, point[1])
		r.Nodes = append(r.Nodes, node)
	}
	slices.Sort(rows)
	rows = slices.Compact(rows)
	slices.SortFunc(r.Nodes, func(a, b Step) int {
		if a.Point[1] != b.Point[1] {
			return cmp.Compare(a.Point[1], b.Point[1])
		}
		index, _ := slices.BinarySearch(rows, a.Point[1])
		if index%2 != 0 {
			return cmp.Compare(b.Point[0], a.Point[0])
		}
		return cmp.Compare(a.Point[0], b.Point[0])
	})
	for _, edge := range g.Edges {
		if len(edge) != 5 || !g.NodeOrigins[edge[1]].Executable {
			continue
		}
		if edge[0] == "_start" {
			r.Entry = edge[1]
		} else if g.NodeOrigins[edge[0]].Executable {
			r.Edges = append(r.Edges, edge)
		}
	}
	if !r.valid() {
		return Reply{Error: "invalid"}
	}
	return Reply{}
}
