package chats

import (
	"context"
	"encoding/json"
	"io"
	"net/url"
	"path"
	"strings"

	"grigdesk.local/tools/client/core/internal/chat"
	"grigdesk.local/tools/client/core/platform/transport"
	shared "grigdesk.local/tools/shared/chat"
)

const (
	audioLimit = 256 << 20
	videoLimit = 1 << 30
	asfHeader  = "\x30\x26\xb2\x75\x8e\x66\xcf\x11\xa6\xd9\x00\xaa\x00\x62\xce\x6c"
	asfAudio   = "\x40\x9e\x69\xf8\x4d\x5b\xcf\x11\xa8\xfd\x00\x80\x5f\x5c\x44\x2b"
	asfVideo   = "\xc0\xef\x19\xbc\x4d\x5b\xcf\x11\xa8\xfd\x00\x80\x5f\x5c\x44\x2b"
)

// MediaPath разбирает ссылку без обращения к сети или файловой системе.
// Даже file: и sandbox: именуют путь на сервере. Декодируем его ровно один раз.
func MediaPath(source string) string {
	if len(source) > 8192 || strings.ContainsAny(source, "?#") {
		return ""
	}
	u, err := url.Parse(source)
	if err != nil || u.Host != "" || u.User != nil || u.Opaque != "" {
		return ""
	}
	if u.Scheme != "" && (u.Scheme != "file" && u.Scheme != "sandbox" ||
		!path.IsAbs(u.Path) || strings.HasPrefix(u.Path, "/api/")) {
		return ""
	}
	name := strings.TrimPrefix(u.Path, "./")
	if path.IsAbs(name) != path.IsAbs(u.Path) || !chat.ValidMediaName(name) {
		return ""
	}
	return name
}

// Контейнер WebM встречается и в звуковых записях. Проверка дорожки
// не позволяет загрузить ролик, просто переименованный в .weba.
func webmVideo(data string) bool {
	return strings.Contains(data, "V_VP8") || strings.Contains(data, "V_VP9") ||
		strings.Contains(data, "V_AV1")
}

// У транспортного потока проверяем начало четырёх последовательных пакетов.
// В M2TS перед каждым пакетом находится ещё четыре байта с меткой времени.
func transportStream(header []byte, stride int) bool {
	if len(header) < 4*stride {
		return false
	}
	for pos := stride - 188; pos < 4*stride; pos += stride {
		if header[pos] != 0x47 || header[pos+3]&0x30 == 0 {
			return false
		}
	}
	return true
}

// Проверка нужна и для загруженных вложений. Прежний сервер возвращает
// application/octet-stream для любого файла, в том числе переименованного текста.
func matchesMedia(kind string, header []byte) bool {
	if len(header) < 12 {
		return false
	}

	data := string(header)
	switch kind {
	case "audio/wav":
		return (data[:4] == "RIFF" || data[:4] == "RIFX" || data[:4] == "RF64") && data[8:12] == "WAVE"
	case "audio/mpeg":
		tag := data[:3] == "ID3" && header[3] >= 2 && header[3] <= 4 && header[4] != 255 &&
			(header[6]|header[7]|header[8]|header[9]) < 128
		return tag || header[0] == 255 && header[1]&0xe6 == 0xe2 && header[1]&0x18 != 8
	case "audio/flac":
		return data[:4] == "fLaC"
	case "audio/ogg":
		return data[:4] == "OggS" && (strings.Contains(data, "OpusHead") ||
			strings.Contains(data, "\x01vorbis") || strings.Contains(data, "Speex   ") ||
			strings.Contains(data, "\x7fFLAC"))
	case "audio/aac":
		return data[:4] == "ADIF" || header[0] == 255 && header[1]&0xf6 == 0xf0
	case "audio/mp4":
		brand := data[8:12]
		return data[4:8] == "ftyp" && (brand == "M4A " || brand == "M4B " || brand == "isom" ||
			brand == "mp41" || brand == "mp42" || brand[:3] == "iso" && brand[3] >= '2' && brand[3] <= '9')
	case "audio/aiff":
		return data[:4] == "FORM" && (data[8:12] == "AIFF" || data[8:12] == "AIFC")
	case "audio/amr":
		return strings.HasPrefix(data, "#!AMR\n") || strings.HasPrefix(data, "#!AMR-WB\n")
	case "audio/x-caf":
		return data[:6] == "caff\x00\x01" && data[8:12] == "desc"
	case "audio/x-ms-wma":
		return strings.HasPrefix(data, asfHeader) && strings.Contains(data, asfAudio) &&
			!strings.Contains(data, asfVideo)
	case "audio/webm":
		return data[:4] == "\x1a\x45\xdf\xa3" && strings.Contains(data, "webm") &&
			(strings.Contains(data, "A_OPUS") || strings.Contains(data, "A_VORBIS")) && !webmVideo(data)
	case "video/webm":
		return data[:4] == "\x1a\x45\xdf\xa3" && strings.Contains(data, "webm") && webmVideo(data)
	case "video/x-matroska":
		return data[:4] == "\x1a\x45\xdf\xa3" && strings.Contains(data, "matroska") &&
			strings.Contains(data, "V_")
	case "video/mp4":
		brand := data[8:12]
		return data[4:8] == "ftyp" && (brand == "isom" || brand == "mp41" || brand == "mp42" ||
			brand == "M4V " || brand == "avc1" || brand == "dash" || brand == "MSNV" ||
			brand[:3] == "iso" && brand[3] >= '2' && brand[3] <= '9')
	case "video/quicktime":
		return data[4:12] == "ftypqt  "
	case "video/3gpp":
		return data[4:11] == "ftyp3gp"
	case "video/3gpp2":
		return data[4:11] == "ftyp3g2" && data[11] >= 'a' && data[11] <= 'c'
	case "video/x-msvideo":
		return data[:4] == "RIFF" && data[8:12] == "AVI "
	case "video/mpeg":
		return data[:4] == "\x00\x00\x01\xba" || data[:4] == "\x00\x00\x01\xb3"
	case "video/mp2t":
		return transportStream(header, 188) || transportStream(header, 192)
	case "video/x-ms-wmv", "video/x-ms-asf":
		return strings.HasPrefix(data, asfHeader) && strings.Contains(data, asfVideo)
	case "video/x-flv":
		return data[:4] == "FLV\x01" && (header[4] == 1 || header[4] == 5)
	case "video/x-f4v":
		return data[4:12] == "ftypf4v "
	case "video/ogg":
		return data[:4] == "OggS" && strings.Contains(data, "\x80theora")
	}
	return false
}

// CanImportAudio разрешает звуковой студии передать ссылку читателю разговора.
// Вложения принадлежат отдельному маршруту и не являются результатами агента.
func CanImportAudio(id, name string) bool {
	return chat.ValidID(id) && chat.ValidMediaName(name) && shared.AudioMIME(name) != "" &&
		!strings.HasPrefix(name, chat.AttachmentPrefix)
}

// DownloadMedia не передаёт серверу путь назначения на устройстве. Тело потока
// записывается только после проверки типа, размера и сигнатуры в начале ответа.
func DownloadMedia(ctx context.Context, port int, id, name string, out io.Writer) string {
	if port == 0 || !chat.ValidID(id) || !chat.ValidMediaName(name) {
		return "invalid"
	}

	endpoint := "/api/chat/" + id + "/media"
	token, attachment := strings.CutPrefix(name, chat.AttachmentPrefix)
	var body []byte
	if attachment {
		endpoint = chat.AttachmentPrefix + url.PathEscape(token)
	} else {
		body, _ = json.Marshal(map[string]string{"path": name})
	}

	audio, video := shared.AudioMIME(name), shared.VideoMIME(name)
	return transport.Binary(ctx, port, endpoint, body, func(kind string, size int64, src io.Reader) string {
		legacy := attachment && kind == "application/octet-stream"
		canPlayAudio := audio != "" && size <= audioLimit && (kind == audio || legacy)
		canPlayVideo := video != "" && size <= videoLimit && (kind == video || legacy)
		if size < 12 || !canPlayAudio && !canPlayVideo {
			return "invalid"
		}

		header := make([]byte, min(size, 4096))
		if _, err := io.ReadFull(src, header); err != nil {
			return "invalid"
		}
		if !(canPlayAudio && matchesMedia(audio, header) || canPlayVideo && matchesMedia(video, header)) {
			return "invalid"
		}
		if n, err := out.Write(header); err != nil || n != len(header) {
			return "incompleteDownload"
		}

		rest := size - int64(len(header))
		n, err := io.Copy(out, io.LimitReader(src, rest+1))
		if err != nil || n != rest || ctx.Err() != nil {
			return "incompleteDownload"
		}
		return ""
	})
}
