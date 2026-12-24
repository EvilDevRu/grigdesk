package connection

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"os"

	"grigdesk.local/tools/client/core/platform/transport"
)

// Ключ маршрутов привязан к защищённой ОС личности этого устройства.
// В файле профилей нет ни открытого токена VPS, ни кода привязки.
func routeCipher(cert tls.Certificate) (cipher.AEAD, error) {
	secret, err := x509.MarshalPKCS8PrivateKey(cert.PrivateKey)
	if err != nil {
		return nil, err
	}
	defer clear(secret)
	key, err := hkdf.Key(sha256.New, secret, nil, "GrigDesk Qt saved routes v1", 32)
	if err != nil {
		return nil, err
	}
	defer clear(key)
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(block)
}

// Адрес и пин связывают запись с конкретным профилем. Смена имени
// компьютера не должна требовать повторной привязки.
func (p profile) binding() []byte {
	return []byte(p.Pin + "/" + p.Address())
}

// Шифруем только данные повторного входа. Одноразового кода и срока
// приглашения в типе Routes нет даже до сериализации.
func (p *profile) seal(cert tls.Certificate, routes *transport.Routes) error {
	box, err := routeCipher(cert)
	if err != nil {
		return err
	}
	raw, err := json.Marshal(routes)
	if err != nil {
		return err
	}
	defer clear(raw)
	p.Routes = base64.RawStdEncoding.EncodeToString(box.Seal(nil, nil, raw, p.binding()))
	return nil
}

// Повреждённую запись нельзя открывать как прямое соединение с VPS.
// Проверяем формат расшифрованного маршрута наравне с новым приглашением.
func (p profile) routes(cert tls.Certificate) (*transport.Routes, error) {
	data, err := base64.RawStdEncoding.DecodeString(p.Routes)
	if err != nil {
		return nil, err
	}
	box, err := routeCipher(cert)
	if err != nil {
		return nil, err
	}
	raw, err := box.Open(nil, nil, data, p.binding())
	if err != nil {
		return nil, err
	}
	defer clear(raw)
	var routes transport.Routes
	if json.Unmarshal(raw, &routes) != nil || !routes.Valid() || routes.Primary(p.Pin) != p.Server {
		return nil, os.ErrInvalid
	}
	return &routes, nil
}
