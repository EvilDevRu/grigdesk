package chat

import "testing"

// Имена вложений остаются пригодными для поиска независимо от наличия файла.
// Подпись с путём, выход из каталога и подмена типа не дают активную кнопку.
func TestMediaAttachments(t *testing.T) {
	m := Message{Role: "assistant", Attachments: []Attachment{
		{File: "first.wav", Name: "Запись.WAV"},
		{File: "../test.ogg", Name: "copy.ogg"},
		{File: "other.mp3", Name: "../file.mp3"},
		{File: "doc.txt", Name: "file.mp3"},
		{File: "second.wav", Name: "Запись.WAV"},
		{File: "demo.mp4", Name: "Запись.MP4"},
		{File: "doc.txt", Name: "film.mp4"},
		{File: "../other.mov", Name: "film.mov"},
	}}
	row := m.Public()
	if len(row.Files) != 8 || len(row.MediaFiles) != 3 ||
		row.MediaFiles[0] != (MediaFile{Path: AttachmentPrefix + "first.wav", Kind: "audio"}) ||
		row.MediaFiles[4] != (MediaFile{Path: AttachmentPrefix + "second.wav", Kind: "audio"}) ||
		row.MediaFiles[5] != (MediaFile{Path: AttachmentPrefix + "demo.mp4", Kind: "video"}) {
		t.Fatal(row)
	}
}
