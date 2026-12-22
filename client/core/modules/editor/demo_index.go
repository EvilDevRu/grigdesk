package editor

import (
	"slices"
	"strconv"
	"strings"

	"grigdesk.local/tools/client/core/internal/linechanges"
)

// В учебном режиме каждую замену представляем неделимой парой.
// Координаты привязаны к текущим версиям обеих сторон сравнения.
func preview(q Query, before, after string) partial {
	fingerprint := hash(before + "\x00" + after)
	result := partial{
		Path: q.Path, Group: q.Group, Fingerprint: fingerprint,
		Token: hash(q.Root + "\x00" + q.Path + "\x00" + q.Group + "\x00" + fingerprint),
		Hunks: []hunk{},
	}
	left, right := linechanges.Lines(before), linechanges.Lines(after)
	for i, piece := range linechanges.Blocks(before, after) {
		item := hunk{ID: strconv.Itoa(i + 1)}
		for j := range max(piece.OldCount, piece.NewCount) {
			change := atom{ID: item.ID + ":" + strconv.Itoa(j+1)}
			if j < piece.OldCount {
				change.OldLine = piece.OldStart + j
				change.OldText = left[change.OldLine-1]
			}
			if j < piece.NewCount {
				change.NewLine = piece.NewStart + j
				change.NewText = right[change.NewLine-1]
			}
			item.Atoms = append(item.Atoms, change)
		}
		result.Hunks = append(result.Hunks, item)
	}
	return result
}

// Для снятия из индекса меняются выбранные стороны. Остальные строки
// сохраняют прежнее состояние, устаревшие токены отклоняются целиком.
func (c *checkout) partial(q Query, before, after string) Reply {
	data := preview(q, before, after)
	if q.Kind == "partial-diff" {
		return demoReply(q, data)
	}
	if data.Token != q.Token {
		return Reply{Error: "editorGitFailed"}
	}
	source := linechanges.Lines(before)
	pieces := linechanges.Blocks(before, after)
	var output strings.Builder
	used, next := 0, 0
	for i, item := range data.Hunks {
		end := pieces[i].OldStart - 1
		output.WriteString(strings.Join(source[next:end], ""))
		for _, atom := range item.Atoms {
			chosen := slices.Contains(q.Atoms, atom.ID)
			if chosen {
				used++
			}
			if chosen == (q.Group == "work") {
				output.WriteString(atom.NewText)
			} else {
				output.WriteString(atom.OldText)
			}
		}
		next = end + pieces[i].OldCount
	}
	if used != len(q.Atoms) {
		return invalid()
	}
	output.WriteString(strings.Join(source[next:], ""))
	if _, committed := c.head[q.Path]; !committed && output.Len() == 0 && q.Group == "staged" {
		delete(c.staged, q.Path)
	} else {
		c.staged[q.Path] = output.String()
	}
	return demoReply(q, receipt{OK: true})
}
