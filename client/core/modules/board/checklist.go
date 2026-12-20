package board

import (
	"cmp"
	"encoding/json"
	"slices"
	"strconv"
	"strings"
)

type Check struct {
	ID       string `json:"id"`
	Title    string `json:"title"`
	Depth    int    `json:"depth"`
	Complete bool   `json:"complete"`
}

type point struct {
	ID, ParentID, SortIndex json.RawMessage
	Title, IsComplete       string
}

type node struct {
	row      Check
	parent   string
	order    int
	children []*node
}

// У одних поставщиков пункты приходят массивом, у других — словарём.
// Читаем идентификаторы как строки, в частности "00" бывает корнем списка.
func points(raw json.RawMessage) map[string]point {
	var items map[string]point
	if len(raw) != 0 && raw[0] == '[' {
		var list []point
		if json.Unmarshal(raw, &list) != nil {
			return nil
		}
		items = make(map[string]point, len(list))
		for i, value := range list {
			items[strconv.Itoa(i)] = value
		}
	} else if json.Unmarshal(raw, &items) != nil {
		return nil
	}
	return items
}

// Заголовки нулевой глубины не являются флажками. Обход со стеком и
// множеством посещённых вершин сохраняет циклы и сирот по одному разу.
func checklist(raw json.RawMessage) []Check {
	items := points(raw)
	byID := make(map[string]*node, len(items))
	sorted := make([]*node, 0, len(items))
	for key, item := range items {
		id := cmp.Or(scalar(item.ID), key)
		if byID[id] != nil || strings.TrimSpace(item.Title) == "" {
			continue
		}
		order, _ := strconv.Atoi(scalar(item.SortIndex))
		value := &node{
			row:    Check{ID: id, Title: item.Title, Complete: item.IsComplete == "Y"},
			parent: scalar(item.ParentID), order: order,
		}
		byID[id] = value
		sorted = append(sorted, value)
	}
	slices.SortFunc(sorted, func(a, b *node) int {
		return cmp.Or(cmp.Compare(a.order, b.order), cmp.Compare(a.row.ID, b.row.ID))
	})
	var roots []*node
	for _, n := range sorted {
		parent := byID[n.parent]
		if parent == nil || parent == n || n.parent == "0" {
			roots = append(roots, n)
		} else {
			parent.children = append(parent.children, n)
		}
	}

	var result []Check
	for _, root := range append(roots, sorted...) {
		stack := []*node{root}
		for len(stack) != 0 {
			n := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			if byID[n.row.ID] == nil {
				continue
			}
			delete(byID, n.row.ID)
			result = append(result, n.row)
			for i := len(n.children) - 1; i >= 0; i-- {
				child := n.children[i]
				child.row.Depth = n.row.Depth + 1
				stack = append(stack, child)
			}
		}
	}
	return result
}
