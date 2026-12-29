//go:build grigdesk_probe

package main

// typedef int (*ProbeService)(char*, int);
// static inline int probeService(ProbeService service, char* output, int size) {
//     return service(output, size);
// }
import "C"

import "grigdesk.local/tools/client/core/application"

// GrigdeskProbe регистрирует доступ к службе до создания первого окна.
// Проверка процесса и чтение ключа остаются за пределами QML.
//
//export GrigdeskProbe
func GrigdeskProbe(port C.int, service C.ProbeService) {
	if port <= 0 || port > 65535 || service == nil {
		return
	}

	application.ConfigureProbe(int(port), func() int {
		return int(C.probeService(service, nil, 0))
	}, func() string {
		var buffer [43]C.char
		defer clear(buffer[:])

		n := C.probeService(service, &buffer[0], C.int(len(buffer)))
		if int(n) != len(buffer) {
			return ""
		}

		return C.GoStringN(&buffer[0], n)
	})
}
