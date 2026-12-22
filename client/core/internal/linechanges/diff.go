// Package linechanges сравнивает строки редактора и рабочих копий конвейера.
// Координаты отсчитываются от единицы, как в нумерации исходников.
package linechanges

import (
	"slices"
	"sort"
	"strings"
)

type Block struct {
	OldStart int `json:"oldStart"`
	NewStart int `json:"newStart"`
	OldCount int `json:"oldCount"`
	NewCount int `json:"newCount"`
}

type point struct {
	old  int
	next int
}

// Разделитель остаётся в строке. Отсутствие последнего перевода строки
// считается изменением даже при полностью совпадающем печатном тексте.
func Lines(source string) []string {
	rows := strings.SplitAfter(source, "\n")
	if len(rows) > 0 && rows[len(rows)-1] == "" {
		rows = rows[:len(rows)-1]
	}
	return rows
}

// Идентификатор 0 означает повтор. Остальные позиции считаются от единицы,
// чтобы единственную первую строку можно было использовать как опору.
func positions(rows []string) map[string]int {
	result := make(map[string]int)
	for i, row := range rows {
		if _, ok := result[row]; ok {
			result[row] = 0
		} else {
			result[row] = i + 1
		}
	}
	return result
}

// Для больших фрагментов берём возрастающую цепочку уникальных совпадений.
// Это сохраняет порядок строк на обеих сторонах без квадратичной таблицы.
func anchors(a, b []string) []point {
	left, right := positions(a), positions(b)
	chain := []int{}
	links := []int{}
	candidates := []point{}
	for i, row := range a {
		col := right[row] - 1
		if left[row] == 0 || col < 0 {
			continue
		}
		place := sort.Search(len(chain), func(n int) bool {
			return candidates[chain[n]].next >= col
		})
		previous := -1
		if place > 0 {
			previous = chain[place-1]
		}
		links = append(links, previous)
		if place == len(chain) {
			chain = append(chain, len(candidates))
		} else {
			chain[place] = len(candidates)
		}
		candidates = append(candidates, point{i, col})
	}
	if len(chain) == 0 {
		return nil
	}
	var out []point
	for at := chain[len(chain)-1]; at >= 0; at = links[at] {
		out = append(out, candidates[at])
	}
	slices.Reverse(out)
	return out
}

// Для коротких повторяющихся фрагментов точная общая подпоследовательность
// даёт отдельные метки правок даже в однотипных данных и списках.
func common(a, b []string) []point {
	cols := len(b) + 1
	matrix := make([]int, (len(a)+1)*cols)
	for i := len(a) - 1; i >= 0; i-- {
		for j := len(b) - 1; j >= 0; j-- {
			pos := i*cols + j
			if a[i] == b[j] {
				matrix[pos] = 1 + matrix[pos+cols+1]
			} else {
				matrix[pos] = max(matrix[pos+1], matrix[pos+cols])
			}
		}
	}
	var matches []point
	for i, j := 0, 0; i < len(a) && j < len(b); {
		pos := i*cols + j
		if a[i] == b[j] {
			matches = append(matches, point{i, j})
			i++
			j++
		} else if matrix[pos+1] > matrix[pos+cols] {
			j++
		} else {
			i++
		}
	}
	return matches
}

// Ограничиваем глубину разбиения и затраты на точное выравнивание.
// Вырожденный блок остаётся целиком видимым и не влияет на применение Git.
func (d *difference) compare(a, b []string, x, y, depth int) {
	for len(a) > 0 && len(b) > 0 && a[0] == b[0] {
		x++
		y++
		a, b = a[1:], b[1:]
	}
	for len(a) > 0 && len(b) > 0 && a[len(a)-1] == b[len(b)-1] {
		a, b = a[:len(a)-1], b[:len(b)-1]
	}
	if len(a)+len(b) == 0 {
		return
	}

	var matches []point
	if len(a) > 0 && len(b) > 0 && depth < 12 {
		cells := int64(len(a)+1) * int64(len(b)+1)
		if cells <= 100000 && cells <= d.remaining {
			d.remaining -= cells
			matches = common(a, b)
		} else {
			matches = anchors(a, b)
		}
	}
	if len(matches) == 0 {
		d.pieces = append(d.pieces, Block{x, y, len(a), len(b)})
		return
	}

	i, j := 0, 0
	for _, match := range matches {
		d.compare(a[i:match.old], b[j:match.next], x+i, y+j, depth+1)
		i, j = match.old+1, match.next+1
	}
	d.compare(a[i:], b[j:], x+i, y+j, depth+1)
}

type difference struct {
	pieces    []Block
	remaining int64
}

// Передаём в Qt только координаты отличий. Кадры, цвета и переключение
// раскладки не требуют новых запросов к серверу или копии каждой строки.
func Blocks(before, after string) []Block {
	d := difference{pieces: []Block{}, remaining: 2000000}
	d.compare(Lines(before), Lines(after), 1, 1, 0)
	return d.pieces
}
