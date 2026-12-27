package linechanges

import (
	"slices"
	"testing"
)

// Патчи из двух hunks сохраняют обе части и видимый разрыв. Заголовки файлов
// и границы hunks не должны становиться добавлениями или удалениями.
func TestUnifiedPatch(t *testing.T) {
	patch := "diff --git a/a.go b/a.go\n" +
		"index 111..222 100644\n" +
		"--- a/a.go\n+++ b/a.go\n" +
		"@@ -1,3 +1,3 @@\n old\n-removed\n+added\n tail\n" +
		"@@ -10,2 +10,3 @@\n context\n+inserted\n end\n"
	rows, added, removed, truncated := Unified(patch, "update")
	if added != 2 || removed != 1 || truncated {
		t.Fatal(added, removed, truncated)
	}
	want := []Row{
		{Kind: "ctx", Text: "old"},
		{Kind: "del", Text: "removed"},
		{Kind: "add", Text: "added"},
		{Kind: "ctx", Text: "tail"},
		{Kind: "gap"},
		{Kind: "ctx", Text: "context"},
		{Kind: "add", Text: "inserted"},
		{Kind: "ctx", Text: "end"},
	}
	if len(rows) != len(want) {
		t.Fatalf("строки %+v", rows)
	}
	for i := range want {
		if rows[i].Kind != want[i].Kind || rows[i].Text != want[i].Text {
			t.Fatalf("строка %d: %+v, ожидалось %+v", i, rows[i], want[i])
		}
	}
}

// Заголовки следующих файлов и маркер последней строки не входят в дифф.
// Похожие строки внутри диапазона и пустой контекст показываем буквально.
func TestUnifiedMultipleFiles(t *testing.T) {
	patch := "--- a/one.txt\n+++ b/one.txt\n" +
		"@@ -1,2 +1,2 @@\n\n--- прежний текст\n\\ No newline at end of file\n" +
		"+++ новый текст\n\\ No newline at end of file\n" +
		"--- a/two.txt\n+++ b/two.txt\n@@ -1 +1 @@\n-раньше\n+теперь\n" +
		"diff --git a/three.txt b/three.txt\n--- a/three.txt\n+++ b/three.txt\n" +
		"@@ -0,0 +1 @@\n+готово\n"
	rows, added, removed, truncated := Unified(patch, "update")
	want := []Row{
		{Kind: "ctx"},
		{Kind: "del", Text: "-- прежний текст"},
		{Kind: "add", Text: "++ новый текст"},
		{Kind: "gap"},
		{Kind: "del", Text: "раньше"},
		{Kind: "add", Text: "теперь"},
		{Kind: "gap"},
		{Kind: "add", Text: "готово"},
	}
	if added != 3 || removed != 2 || truncated || !slices.Equal(rows, want) {
		t.Fatal(rows, added, removed, truncated)
	}
}

// Старые записи add/delete без hunks несут содержимое файла целиком. Серверный
// маркер сокращения показывается отдельно и не входит в счётчики.
func TestWholeFileAndCut(t *testing.T) {
	rows, added, removed, truncated := Unified("one\ntwo\n", "add")
	if added != 2 || removed != 0 || truncated || len(rows) != 2 || rows[1].Kind != "add" {
		t.Fatal(rows, added, removed, truncated)
	}
	rows, added, removed, truncated = Unified("one\ntwo\n", "delete")
	if added != 0 || removed != 2 || len(rows) != 2 || rows[0].Kind != "del" {
		t.Fatal(rows, added, removed, truncated)
	}
	rows, added, removed, truncated = Unified("@@ -1 +1 @@\n-old\n+new\n… сокращено …\n", "update")
	if !truncated || added != 1 || removed != 1 || rows[len(rows)-1].Kind != "truncated" {
		t.Fatal(rows, added, removed, truncated)
	}
}

// Пара текстов сравнивается тем же LCS и возвращает нейтральные строки с
// точными счётчиками.
func TestRowsFromPair(t *testing.T) {
	rows, added, removed := Rows("one\ntwo\nthree\n", "one\nchanged\nthree\n")
	if added != 1 || removed != 1 {
		t.Fatal(added, removed)
	}
	if len(rows) != 4 || rows[0].Kind != "ctx" || rows[1].Kind != "del" ||
		rows[2].Kind != "add" || rows[3].Kind != "ctx" {
		t.Fatal(rows)
	}
}
