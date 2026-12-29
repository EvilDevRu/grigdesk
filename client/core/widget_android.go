package main

// #include <jni.h>
// #include <stdlib.h>
// #ifndef __cplusplus
// static inline const char *widgetText(JNIEnv *env, jstring input) {
//     return (*env)->GetStringUTFChars(env, input, NULL);
// }
// static inline void widgetRelease(JNIEnv *env, jstring input, const char *bytes) {
//     (*env)->ReleaseStringUTFChars(env, input, bytes);
// }
// static inline jstring widgetResult(JNIEnv *env, const char *text) {
//     return (*env)->NewStringUTF(env, text);
// }
// #endif
import "C"

import (
	"runtime"
	"unsafe"

	"grigdesk.local/tools/client/core/application"
)

// Java передаёт только приватный каталог приложения и существующую личность устройства.
// Память JNI освобождаем до сетевого чтения, не сохраняя значений в настройках виджета.
func widgetString(env *C.JNIEnv, value C.jstring) string {
	if value == 0 {
		return ""
	}

	bytes := C.widgetText(env, value)
	if bytes == nil {
		return ""
	}
	defer C.widgetRelease(env, value, bytes)
	return C.GoString(bytes)
}

// Фоновому заданию Android достаточно общей библиотеки Go без создания окна Qt.
// На всё время вызова JNIEnv закреплён за исходным потоком Java.
//
//export Java_local_grigdesk_qtpreview_PipelineWidget_read
func Java_local_grigdesk_qtpreview_PipelineWidget_read(
	env *C.JNIEnv, _ C.jclass, dir, identity C.jstring,
) C.jstring {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	data := application.PipelineWidget(widgetString(env, dir), widgetString(env, identity))
	text := C.CString(data)
	defer C.free(unsafe.Pointer(text))

	return C.widgetResult(env, text)
}
