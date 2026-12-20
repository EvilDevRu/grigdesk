package editor

import (
	"path"
	"slices"
	"strings"
)

type group struct {
	Repo   string   `json:"repo"`
	Root   string   `json:"root"`
	Branch string   `json:"branch"`
	Paths  []string `json:"paths"`
}

type turnFiles struct {
	Repos    []repository `json:"repos"`
	Groups   []group      `json:"groups"`
	Unmapped int          `json:"unmapped"`
}

// Относительному имени требуется однозначная папка разговора.
// Абсолютные имена сопоставляются только с зарегистрированными деревьями проекта.
func locate(q Query, repos []repository, file string) (group, string) {
	var best group
	absolute := path.IsAbs(file)
	name := ""
	for _, repo := range repos {
		for _, entry := range repo.Trees {
			if absolute {
				if !strings.HasPrefix(file, entry.Path+"/") || len(best.Root) >= len(entry.Path) {
					continue
				}
			} else if (q.Repo != "" && q.Repo != repo.Key) || (q.Repo == "" && len(repos) != 1) ||
				q.Root != "" && q.Root != entry.Path || q.Root == "" && !entry.Main {
				continue
			}
			best = group{Repo: repo.Key, Root: entry.Path, Branch: entry.Branch}
			name = strings.TrimPrefix(file, entry.Path+"/")
		}
	}
	return best, name
}

// Результат ограничен перечнем путей. Для чтения статуса и содержимого
// пользователь выбирает группу, все обычные проверки сервера сохраняются.
func mapTurn(q Query, repos []repository) turnFiles {
	result := turnFiles{Repos: repos, Groups: []group{}}
	index := map[string]int{}
	for _, file := range q.Paths {
		info, name := locate(q, repos, file)
		if info.Root == "" || !validPath(name) {
			result.Unmapped++
			continue
		}
		id, found := index[info.Root]
		if !found {
			id = len(result.Groups)
			index[info.Root] = id
			result.Groups = append(result.Groups, info)
		}
		row := &result.Groups[id]
		if !slices.Contains(row.Paths, name) {
			row.Paths = append(row.Paths, name)
		}
	}
	return result
}
