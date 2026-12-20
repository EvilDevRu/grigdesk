package connection

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"time"
)

// Одна личность устройства переживает закрытие клиента и потерю ответа pair.
// Сертификат и ключ хранятся вместе в системной связке, отдельно от профилей.
func generateIdentity() (string, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return "", err
	}
	raw, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return "", err
	}

	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	if err != nil {
		return "", err
	}
	now := time.Now()
	template := &x509.Certificate{
		SerialNumber: serial.Add(serial, big.NewInt(1)),
		Subject:      pkix.Name{CommonName: "GrigDesk Qt"},
		NotBefore:    now.Add(-time.Hour),
		NotAfter:     now.AddDate(10, 0, 0),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth},
	}
	cert, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		return "", err
	}
	chain := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: cert})
	secret := pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: raw})
	return string(chain) + string(secret), nil
}

// Пустой аргумент запрашивает чтение, непустой — запись в хранилище ОС.
// Отказ хранилища и повреждённая пара никогда не приводят к перезаписи ключа.
func (m *manager) identity(create bool) (tls.Certificate, string) {
	const failure = "keyringUnavailable"
	if m.cert.PrivateKey != nil {
		return m.cert, ""
	}
	value, ok := m.vault("")
	if !ok {
		return tls.Certificate{}, failure
	}
	if value == "" {
		if !create {
			return tls.Certificate{}, "identityMissing"
		}
		created, err := generateIdentity()
		if err != nil {
			return tls.Certificate{}, failure
		}
		value, ok = m.vault(created)
		if !ok || value != created {
			return tls.Certificate{}, failure
		}
	}

	cert, err := tls.X509KeyPair([]byte(value), []byte(value))
	if err != nil {
		return tls.Certificate{}, "identityMissing"
	}
	m.cert = cert
	return cert, ""
}
