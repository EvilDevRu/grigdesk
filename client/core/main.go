package main

// #include <stdlib.h>
import "C"

import "grigdesk.local/tools/client/core/application"

// GrigdeskBegin создаёт отменяемый запрос до постановки в очередь Qt.
// В нативный поток уходит только его числовой дескриптор.
//
//export GrigdeskBegin
func GrigdeskBegin() C.ulonglong {
	return C.ulonglong(application.Begin())
}

// GrigdeskCancel освобождает зависшее чтение при смене страницы.
// Завершённый запрос можно безопасно отозвать повторно.
//
//export GrigdeskCancel
func GrigdeskCancel(id C.ulonglong) {
	application.Cancel(uint64(id))
}

// GrigdeskRead передаёт один запрос зарегистрированному модулю.
// Память ответа принадлежит вызывающей стороне до освобождения в мосте Qt.
//
//export GrigdeskRead
func GrigdeskRead(id C.ulonglong, port C.int, request *C.char) *C.char {
	return C.CString(string(application.Read(uint64(id), int(port), []byte(C.GoString(request)))))
}

// GrigdeskSections передаёт список встроенных разделов до загрузки окна.
// Источником путей экранов служит только локальная таблица приложения.
//
//export GrigdeskSections
func GrigdeskSections() *C.char {
	return C.CString(string(application.Sections()))
}

func main() {}
