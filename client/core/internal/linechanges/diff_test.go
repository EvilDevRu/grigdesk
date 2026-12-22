package linechanges

import (
	"math/rand"
	"slices"
	"strings"
	"testing"
)

// Восстанавливаем обе стороны без потери строк. Равные промежутки
// обязаны совпадать, в том числе пустая строка и наличие конечного LF.
func verifyDiff(t *testing.T, left, right string) {
	t.Helper()
	a, b := Lines(left), Lines(right)
	i, j := 0, 0
	for _, piece := range Blocks(left, right) {
		x, y := piece.OldStart-1, piece.NewStart-1
		if x < i || y < j || piece.OldCount+piece.NewCount == 0 || !slices.Equal(a[i:x], b[j:y]) {
			t.Fatalf("Некорректный диапазон %+v после %d,%d", piece, i, j)
		}
		i, j = x+piece.OldCount, y+piece.NewCount
	}
	if !slices.Equal(a[i:], b[j:]) {
		t.Errorf("Пропущен конец после %d,%d", i, j)
	}
}

// Номера строк в ответе считаются от единицы. Вставки на границах файла
// проверяем отдельно от замен и удаления последней строки.
func TestBlocks(t *testing.T) {
	for _, test := range []struct {
		left, right string
		want        []Block
	}{
		{"", "", nil},
		{"a\n", "a\n", nil},
		{"a", "a\n", []Block{{1, 1, 1, 1}}},
		{"a\nb\nc\n", "x\na\nb\nc\nd\n", []Block{{1, 1, 0, 1}, {4, 5, 0, 1}}},
		{"a\nb\nc\nd\n", "a\nc\ne\n", []Block{{2, 2, 1, 0}, {4, 3, 1, 1}}},
		{"", "\n", []Block{{1, 1, 0, 1}}},
	} {
		verifyDiff(t, test.left, test.right)
		if got := Blocks(test.left, test.right); !slices.Equal(got, test.want) {
			t.Fatalf("%q -> %q: %+v", test.left, test.right, got)
		}
	}
}

// Отдельно проверяем худший случай тысяч одинаковых строк и случайные
// повторяющиеся фрагменты с несколькими независимыми изменениями.
func TestDiffRepeats(t *testing.T) {
	verifyDiff(t, strings.Repeat("x\n", 50000), strings.Repeat("y\n", 50000))
	generator := rand.New(rand.NewSource(42))
	sample := func() string {
		var buf strings.Builder
		for range generator.Intn(80) {
			buf.WriteRune('а' + rune(generator.Intn(30)))
			buf.WriteByte('\n')
		}
		return buf.String()
	}
	for range 500 {
		verifyDiff(t, sample(), sample())
	}
}
