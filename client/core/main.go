package main

// #include <stdlib.h>
import "C"

import "grigdesk.local/tools/client/core/application"

// GrigdeskRead передаёт один запрос зарегистрированному модулю.
// Память ответа принадлежит вызывающей стороне до освобождения в мосте Qt.
//
//export GrigdeskRead
func GrigdeskRead(port C.int, request *C.char) *C.char {
	return C.CString(string(application.Dispatch(int(port), []byte(C.GoString(request)))))
}

// GrigdeskSections передаёт список встроенных разделов до загрузки окна.
// Источником путей экранов служит только локальная таблица приложения.
//
//export GrigdeskSections
func GrigdeskSections() *C.char {
	return C.CString(string(application.Sections()))
}

func main() {}
