package api

import (
	"crypto/rand"
	"fmt"
)

// OperationID выдаёт UUID для одного подтверждения. Обновление
// страницы само по себе новый идентификатор не создаёт.
func OperationID() string {
	var data [16]byte
	rand.Read(data[:])
	data[6] = data[6]&0x0f | 0x40
	data[8] = data[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", data[:4], data[4:6], data[6:8], data[8:10], data[10:])
}
