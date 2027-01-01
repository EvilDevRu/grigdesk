package settings

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"strings"

	"grigdesk.local/tools/client/core/platform/transport"
)

var validIconDigest = pattern("^[0-9a-f]{64}$")

// В окно передаём только отпечаток файла своего пакета. У старого сервера
// поле может отсутствовать, а встроенные значки выбирает тема клиента.
func (m manifest) iconDigest() string {
	path, _ := m.Icon.(string)
	digest, ok := strings.CutPrefix(path, "/api/plugins/"+m.ID+"/icon/")
	if m.System || !ok || !validIconDigest(digest) {
		return ""
	}
	return digest
}

// Иконка читается независимо от списка, в том числе у выключенного пакета.
// До декодирования в Qt сверяем размер, тип и отпечаток из снимка реестра.
func pluginIcon(ctx context.Context, port int, id, digest string) Reply {
	if !identifier.MatchString(id) || !validIconDigest(digest) {
		return failure("invalid")
	}

	const limit = 256 << 10
	path := "/api/plugins/" + id + "/icon/" + digest
	var result Reply
	result.Error = transport.Binary(ctx, port, path, nil, func(kind string, size int64, src io.Reader) string {
		if size > limit || kind != "image/png" && kind != "image/jpeg" && kind != "image/webp" {
			return "invalid"
		}
		data, err := io.ReadAll(io.LimitReader(src, limit+1))
		if err != nil || len(data) > limit || http.DetectContentType(data) != kind {
			return "invalid"
		}
		sum := sha256.Sum256(data)
		if hex.EncodeToString(sum[:]) != digest {
			return "invalid"
		}
		result.Image = data
		return ""
	})
	return result
}
