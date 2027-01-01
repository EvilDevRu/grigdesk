package main

// #include <stdlib.h>
// #include <stdint.h>
// typedef int (*DeviceVault)(const char*, char*, int);
// static inline int deviceSecret(DeviceVault vault, const char* input, char* output, int size) {
//     return vault(input, output, size);
// }
import "C"

import (
	"runtime/cgo"
	"unsafe"

	"grigdesk.local/tools/client/core/application"
)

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

// GrigdeskConfigure принимает путь профилей и функцию хранилища до первого запроса.
// Ключ не передаётся ни в JSON, ни в объект окна, ни в строку командного запуска.
//
//export GrigdeskConfigure
func GrigdeskConfigure(directory *C.char, port C.int, vault C.DeviceVault) {
	application.Configure(C.GoString(directory), int(port), func(value string) (string, bool) {
		if vault == nil {
			return "", false
		}
		input := C.CString(value)
		defer C.free(unsafe.Pointer(input))

		var buffer [16384]C.char
		defer clear(buffer[:])
		n := C.deviceSecret(vault, input, &buffer[0], C.int(len(buffer)))
		if n < 0 || int(n) > len(buffer) {
			return "", false
		}
		return C.GoStringN(&buffer[0], n), true
	})
}

// GrigdeskRead передаёт один запрос зарегистрированному модулю.
// Память ответа принадлежит вызывающей стороне до освобождения в мосте Qt.
//
//export GrigdeskRead
func GrigdeskRead(id C.ulonglong, port C.int, request *C.char) *C.char {
	return C.CString(string(application.Read(uint64(id), int(port), []byte(C.GoString(request)))))
}

// GrigdeskUploadRecording принимает открытый Qt файл. Дескриптор недоступен
// из QML и не входит в сериализуемые параметры сетевого запроса.
//
//export GrigdeskUploadRecording
func GrigdeskUploadRecording(id C.ulonglong, port C.int, fd C.intptr_t,
	name *C.char, size C.longlong) *C.char {
	reply := application.UploadRecording(uint64(id), int(port), int(fd), C.GoString(name), int64(size))
	return C.CString(string(reply))
}

// GrigdeskSections передаёт список встроенных разделов до загрузки окна.
// Источником путей экранов служит только локальная таблица приложения.
//
//export GrigdeskSections
func GrigdeskSections() *C.char {
	return C.CString(string(application.Sections()))
}

// Метаданные разбираются отдельно. Копия пароля имеет явную длину и живёт
// только в пределах одного вызова, включая ошибки до отправки запроса.
//
//export GrigdeskLogin
func GrigdeskLogin(id C.ulonglong, port C.int, request, password *C.char, length C.int) *C.char {
	if length < 0 || length > 64<<10 {
		application.Cancel(uint64(id))
		return C.CString(`{"error":"sshPasswordRequired"}`)
	}
	secret := C.GoBytes(unsafe.Pointer(password), length)
	reply := application.Login(uint64(id), int(port), []byte(C.GoString(request)), secret)
	return C.CString(string(reply))
}

// Идентификатор C ABI владеет ровно одним каналом одной сессии.
// Никакие адреса объектов Go вызывающая сторона не получает.
//
//export GrigdeskAttach
func GrigdeskAttach(port C.int, id *C.char) C.uintptr_t {
	channel := application.Attach(int(port), C.GoString(id))
	if channel == nil {
		return 0
	}
	return C.uintptr_t(cgo.NewHandle(channel))
}

// Чтение выполняется вне потока интерфейса. Буфер Qt доступен только
// на время вызова и не сохраняется ни в канале, ни в очереди событий.
//
//export GrigdeskReceive
func GrigdeskReceive(handle C.uintptr_t, data *C.char, length C.int) C.int {
	// Отрицательная длина вызывает панику в unsafe.Slice.
	// Возвращаем ошибку чтения до обращения к дескриптору и буферу Qt.
	if length < 0 {
		return -1
	}

	channel := cgo.Handle(handle).Value().(*application.Channel)
	buf := unsafe.Slice((*byte)(unsafe.Pointer(data)), int(length))
	return C.int(channel.Read(buf))
}

// Положительный ответ означает приём в очередь, не исполнение команды.
// В отличие от идентификатора сессии, ввод может включать нулевые байты.
//
//export GrigdeskInput
func GrigdeskInput(handle C.uintptr_t, data *C.char, length C.int) C.int {
	channel := cgo.Handle(handle).Value().(*application.Channel)
	if channel.Input(C.GoStringN(data, length)) {
		return 1
	}
	return 0
}

// Размер передаётся в ячейках после пересчёта шрифта и геометрии.
// Отказ обрабатывается в Qt как потеря связи, без повтора очереди.
//
//export GrigdeskResize
func GrigdeskResize(handle C.uintptr_t, cols, rows C.int) C.int {
	channel := cgo.Handle(handle).Value().(*application.Channel)
	if channel.Resize(int(cols), int(rows)) {
		return 1
	}
	return 0
}

// Подписка передаёт типизированные пакеты, не байты терминала.
// Дескриптор остаётся во владении Qt до завершения ожидающего чтения.
//
//export GrigdeskSubscribe
func GrigdeskSubscribe(port C.int, request *C.char) C.uintptr_t {
	feed := application.Subscribe(int(port), []byte(C.GoString(request)))
	if feed == nil {
		return 0
	}
	return C.uintptr_t(cgo.NewHandle(feed))
}

// Каждый вызов читает один пакет. Память результата освобождает мост.
//
//export GrigdeskNext
func GrigdeskNext(handle C.uintptr_t) *C.char {
	feed := cgo.Handle(handle).Value().(application.Feed)
	return C.CString(string(feed.Next()))
}

// Остановка прерывает текущее чтение, сохраняя дескриптор до его возврата.
//
//export GrigdeskDetach
func GrigdeskDetach(handle C.uintptr_t) {
	cgo.Handle(handle).Value().(interface{ Stop() }).Stop()
}

// Владелец освобождает дескриптор после завершения последнего обращения.
//
//export GrigdeskRelease
func GrigdeskRelease(handle C.uintptr_t) {
	cgo.Handle(handle).Delete()
}

// GrigdeskFilm передаёт ролик или субтитры в открытый приложением файл.
// Возвращается только ключ ошибки, пустая строка означает полную запись.
//
//export GrigdeskFilm
func GrigdeskFilm(id C.ulonglong, port C.int, project, artifact, kind *C.char, fd C.intptr_t) *C.char {
	reason := application.Film(uint64(id), int(port), C.GoString(project), C.GoString(artifact),
		C.GoString(kind), int(fd))
	return C.CString(reason)
}

// GrigdeskCanImportAudio открывает кнопку студии для звуковых результатов.
// Проверку рабочего каталога при самом копировании снова выполняет сервер.
//
//export GrigdeskCanImportAudio
func GrigdeskCanImportAudio(chatID, name *C.char) C.int {
	if application.CanImportAudio(C.GoString(chatID), C.GoString(name)) {
		return 1
	}
	return 0
}

// GrigdeskChatMediaPath оставляет в документе только адреса записей,
// которые может разобрать тот же модуль при нажатии на ссылку.
//
//export GrigdeskChatMediaPath
func GrigdeskChatMediaPath(source *C.char) *C.char {
	return C.CString(application.ChatMediaPath(C.GoString(source)))
}

// GrigdeskChatResultPath оставляет в документе адрес подготовленного файла.
//
//export GrigdeskChatResultPath
func GrigdeskChatResultPath(source, label *C.char) *C.char {
	return C.CString(application.ChatResultPath(C.GoString(source), C.GoString(label)))
}

// GrigdeskChatMedia передаёт проверенный поток в файл, открытый окном.
// У проигрывателя нет прямого доступа к серверной сессии.
//
//export GrigdeskChatMedia
func GrigdeskChatMedia(id C.ulonglong, port C.int, chatID, name *C.char, fd C.intptr_t) *C.char {
	reason := application.ChatMedia(uint64(id), int(port), C.GoString(chatID), C.GoString(name), int(fd))
	return C.CString(reason)
}

// GrigdeskChatResult передаёт подготовленный файл в открытый окном дескриптор.
// Путь на сервере и место сохранения на устройстве не пересекают C ABI.
//
//export GrigdeskChatResult
func GrigdeskChatResult(id C.ulonglong, port C.int, chatID, name *C.char, fd C.intptr_t) *C.char {
	reason := application.ChatResult(uint64(id), int(port), C.GoString(chatID), C.GoString(name), int(fd))
	return C.CString(reason)
}

func main() {}
