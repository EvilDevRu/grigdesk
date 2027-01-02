package editor

import (
	"maps"
	"path"
	"slices"
	"strconv"
	"strings"
)

// Виртуальная копия начинается с коммита, без рабочего буфера и индекса.
// После удаления чистой папки история ветки остаётся в памяти до выхода из демо.
func (c *checkout) cloneBranch(name string) *checkout {
	return &checkout{
		branch:     name,
		work:       maps.Clone(c.head),
		staged:     maps.Clone(c.head),
		head:       maps.Clone(c.head),
		log:        slices.Clone(c.log),
		history:    maps.Clone(c.history),
		localRules: c.localRules,
	}
}

// Одинаковое имя файла в двух группах Git считаем один раз.
// Версию привязываем к конкретному открытию ветки, а не только к её имени.
func (c *checkout) info(item tree) treeInfo {
	unique := map[string]bool{}
	for _, row := range append(changes(c.head, c.staged), c.workChanges()...) {
		unique[row.Path] = true
	}

	result := treeInfo{tree: item, Changes: len(unique)}
	switch {
	case item.Main:
		result.Blocked = "main"
	case len(unique) > 0:
		result.Blocked = "dirty"
	default:
		result.Version = hash(item.Path + c.log[0].Hash + strconv.Itoa(c.identity))
	}

	return result
}

// И каталог редактора, и список чата читают один набор открытых копий.
// Никакая операция учебного режима не выполняет Git и не обращается к файловой системе.
func (m *memory) worktrees(q Query, rows []tree) Reply {
	main := rows[0].Path
	refs := m.branches[main]

	switch q.Kind {
	case "chat-worktrees":
		return Reply{Data: rows[1:]}
	case "worktree-add":
		return m.addTree(q, rows)
	case "worktree-remove":
		for i, row := range rows {
			if row.Path != q.Root || row.Main {
				continue
			}
			info := m.roots[row.Path].info(row)
			if info.Blocked != "" {
				return Reply{Error: worktreeFailures["worktree_"+info.Blocked]}
			}
			if q.Version != info.Version || !q.Confirmed {
				return Reply{Error: "treeStale"}
			}

			m.copies[main] = slices.Delete(m.copies[main], i-1, i)
			delete(m.roots, row.Path)
			return demoReply(q, receipt{OK: true})
		}

		return invalid()
	}

	snapshot := treeList{Branches: []branch{}}
	used := map[string]string{}
	for _, item := range rows {
		used[item.Branch] = item.Path
		snapshot.Trees = append(snapshot.Trees, m.roots[item.Path].info(item))
	}

	if q.Refs {
		for _, name := range slices.Sorted(maps.Keys(refs)) {
			snapshot.Branches = append(snapshot.Branches, branch{
				Ref:      "refs/heads/" + name,
				Name:     name,
				Kind:     "local",
				Current:  used[name] == main,
				Commit:   hash(refs[name].log[0].Hash),
				Occupied: used[name],
			})
		}
	}

	return demoReply(q, snapshot)
}

// Для существующей ветки повторно открываем её прежний снимок.
// Создание по устаревшей вершине и захват уже открытого дерева отклоняются.
func (m *memory) addTree(q Query, rows []tree) Reply {
	main := rows[0].Path
	refs := m.branches[main]
	source := refs[strings.TrimPrefix(q.Ref, "refs/heads/")]
	if !q.Confirmed || q.Root != main || source == nil || hash(source.log[0].Hash) != q.Version {
		return Reply{Error: "treeStale"}
	}
	if m.roots[q.Folder] != nil {
		return Reply{Error: "treeFolderError"}
	}

	next := source
	if q.Branch != "" {
		if refs[q.Branch] != nil {
			return Reply{Error: "treeOccupied"}
		}
		next = source.cloneBranch(q.Branch)
	}
	for _, row := range rows {
		if row.Branch == next.branch {
			return Reply{Error: "treeOccupied"}
		}
	}

	m.next++
	next.identity = m.next
	item := tree{Path: q.Folder, Name: path.Base(q.Folder), Branch: next.branch}
	refs[next.branch] = next
	m.roots[q.Folder] = next
	m.copies[main] = append(m.copies[main], item)

	return demoReply(q, object{"ok": true, "tree": item})
}
