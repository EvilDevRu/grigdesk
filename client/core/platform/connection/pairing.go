// Package connection выбирает компьютер до создания рабочей области.
// Секреты привязки не входят в снимок состояния и сохранённый список машин.
package connection

import (
	"encoding/base32"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"net"
	"strings"

	"grigdesk.local/tools/client/core/platform/transport"
)

type pairing struct {
	server transport.Server
	code   string
}

// Декодируем прямую привязку компьютера по контракту shared/client/pairingPayload.ts.
// Повторное кодирование проверяет остаточные биты и запрещает переносы внутри строки.
func decodePairing(text string) (pairing, string) {
	const invalid = "invalidPairing"
	if len(text) > 1024 {
		return pairing{}, invalid
	}

	encoded, ok := strings.CutPrefix(strings.ToUpper(strings.TrimSpace(text)), "GRIGDESK:PAIR:1:")
	codec := base32.StdEncoding.WithPadding(base32.NoPadding)
	data, err := codec.DecodeString(encoded)
	if !ok || err != nil || len(data) == 0 || codec.EncodeToString(data) != encoded {
		return pairing{}, invalid
	}
	if data[0] == 6 {
		return pairing{}, "unsupportedAddress"
	}

	const suffix = 2 + 32 + 24
	var host string
	switch {
	case data[0] == 4 && len(data) == 5+suffix:
		host = net.IP(data[1:5]).String()
	case data[0] == 0x48 && len(data) >= 2+suffix && len(data) == 2+int(data[1])+suffix:
		host = string(data[2 : 2+int(data[1])])
	default:
		return pairing{}, invalid
	}

	fields := data[len(data)-suffix:]
	server := transport.Server{
		Host: host,
		Port: int(binary.BigEndian.Uint16(fields)),
		Pin:  hex.EncodeToString(fields[2:34]),
	}
	if !server.Valid() {
		return pairing{}, invalid
	}

	return pairing{
		server: server,
		code:   base64.RawURLEncoding.EncodeToString(fields[34:]),
	}, ""
}
