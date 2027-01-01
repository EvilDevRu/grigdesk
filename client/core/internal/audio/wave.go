// Package audio проверяет общий для дублей и записей сцен контракт WAV.
// Транспорт передаёт поток, а решение о фиксации файла остаётся у Qt.
package audio

import (
	"encoding/binary"
	"io"
	"regexp"
)

const MaxBytes = 64 << 20

var takeID = regexp.MustCompile("^[0-9a-f]{32}$")

// ValidTake разрешает ровно один идентификатор серверной записи.
// Ни адрес, ни путь назначения в имя удалённого ресурса не подставляются.
func ValidTake(id string) bool {
	return takeID.MatchString(id)
}

// ValidPeaks задаёт общий размер и шкалу для огибающей в библиотеке и
// в независимой копии, добавленной в презентацию.
func ValidPeaks(peaks []int) bool {
	if len(peaks) != 160 {
		return false
	}
	for _, level := range peaks {
		if level < 0 || level > 100 {
			return false
		}
	}
	return true
}

// CopyWave сверяет длину ответа с RIFF до записи первого байта. Оборванный
// или увеличившийся поток не станет доступной для прослушивания копией.
func CopyWave(out io.Writer, kind string, size int64, src io.Reader) string {
	if kind != "audio/wav" || size < 44 || size > MaxBytes {
		return "invalid"
	}

	var header [12]byte
	if _, err := io.ReadFull(src, header[:]); err != nil || string(header[:4]) != "RIFF" ||
		string(header[8:]) != "WAVE" || int64(binary.LittleEndian.Uint32(header[4:]))+8 != size {
		return "invalid"
	}
	if n, err := out.Write(header[:]); err != nil || n != len(header) {
		return "incompleteDownload"
	}

	rest := size - int64(len(header))
	if n, err := io.Copy(out, io.LimitReader(src, rest+1)); err != nil || n != rest {
		return "incompleteDownload"
	}
	return ""
}
