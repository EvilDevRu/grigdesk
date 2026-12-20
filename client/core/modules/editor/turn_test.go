package editor

import (
	"slices"
	"testing"
)

// Вложенный зарегистрированный worktree имеет приоритет над его родителем.
// Абсолютные пути только из текста хода, без подходящего корня, недоступны.
func TestTurnGroups(t *testing.T) {
	repos := []repository{
		{Key: "api", Trees: []tree{
			{Path: "/work/project", Main: true},
			{Path: "/work/project/wt"},
		}},
		{Key: "web", Trees: []tree{{Path: "/work/web", Main: true}}},
	}
	q := Query{
		Repo: "api", Root: "/work/project/wt",
		Paths: []string{
			"src/main.go", "/work/project/wt/src/main.go", "/work/project/README.md",
			"/work/web/app.js", "/other/app", "../outside", "/work/project/wt/.git/config",
		},
	}
	result := mapTurn(q, repos)
	if len(result.Groups) != 3 || result.Unmapped != 3 {
		t.Fatal(result)
	}
	first := result.Groups[0]
	if first.Root != q.Root || !slices.Equal(first.Paths, []string{"src/main.go"}) {
		t.Error(first)
	}
	if got := mapTurn(Query{Paths: []string{"a.go"}}, repos); len(got.Groups) > 0 {
		t.Error("Неоднозначный относительный путь", got)
	}
}
