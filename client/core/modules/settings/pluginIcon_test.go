//go:build linux && !android

package settings

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"image"
	"image/png"
	"net/http"
	"strings"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// В карточке остаётся только отпечаток своего пакета. Чужой адрес и даже
// одноимённое поле из ответа сервера не должны стать источником изображения.
func TestPluginIconCatalog(t *testing.T) {
	digest := strings.Repeat("a", 64)
	list := strings.ReplaceAll(`{"plugins":[
		{"id":"sample","enabled":false,"icon":"/api/plugins/sample/icon/DIGEST"},
		{"id":"foreign","icon":"/api/plugins/sample/icon/DIGEST"},
		{"id":"external","icon":"https://HIDDEN/image.png","iconDigest":"DIGEST"},
		{"id":"code","system":true,"icon":"/api/plugins/code/icon/DIGEST"},
		{"id":"broken","icon":{"path":"HIDDEN"}},
		{"id":"suffix","icon":"/api/plugins/suffix/icon/DIGEST?HIDDEN"},
		{"id":"missing","icon":null}
	]}`, "DIGEST", digest)
	q := Query{Kind: "read", Resource: "plugins"}
	reply := run(t, q, get("/api/plugins", list))
	expect(t, reply, "")
	cards := reply.Items.([]plugin)
	if len(cards) != 7 || cards[0].IconDigest != digest {
		t.Fatal(cards)
	}
	for _, card := range cards[1:] {
		if card.IconDigest != "" {
			t.Error(card.ID)
		}
	}
}

// Проверяем отдельное чтение с авторизацией. Подмена тела, неподходящий тип
// и превышение лимита оставляют окно без картинки, но не меняют настройки.
func TestPluginIcon(t *testing.T) {
	var pngData bytes.Buffer
	if err := png.Encode(&pngData, image.NewGray(image.Rect(0, 0, 24, 24))); err != nil {
		t.Fatal(err)
	}
	data := pngData.Bytes()
	digest := fmt.Sprintf("%x", sha256.Sum256(data))
	q := Query{Kind: "read", Resource: "pluginIcon", ID: "sample", Target: digest}
	const prefix = "/api/plugins/sample/icon/"
	got := run(t, q, get(prefix+digest, string(data)))
	if got.Error != "" || !bytes.Equal(got.Image, data) {
		t.Fatal(got.Error)
	}

	for _, test := range []struct {
		kind    string
		body    []byte
		changed bool
	}{
		{"image/png", []byte("<svg/>"), false},
		{"image/jpeg", data, false},
		{"image/png", append(bytes.Clone(data), 0), true},
		{"image/png", append(bytes.Clone(data), make([]byte, 256<<10)...), false},
	} {
		q.Target = fmt.Sprintf("%x", sha256.Sum256(test.body))
		if test.changed {
			q.Target = digest
		}
		port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
			w.Header().Set("Content-Type", test.kind)
			w.Write(test.body)
		})
		reply := Handle(t.Context(), port, q)
		if reply.Error != "invalid" || len(reply.Image) > 0 {
			t.Error(test.kind, len(test.body), reply.Error)
		}
	}
	q.Target = digest + "/other"
	expect(t, run(t, q), "invalid")
}
