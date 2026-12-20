import QtQuick
import "../../state"

// Запись живёт дольше страницы. Уход в чат не теряет ответ и не даёт
// переключить порт, пока подтверждение первой команды ещё в пути.
Operation {
    id: writer
    required property var reader
    property var pending: null
    property var draft: null
    signal finished(var query, var result)
    running: !!pending

    function reason(code) {
        return code === "expired" ? "boardExpired" : code === "rejected" ? "boardRejected" : code
    }

    // Запоминаем только хранилище соответствующего черновика, без ссылки
    // на страницу. Его содержимое не должно попасть в запрос к драйверу.
    function submit(query, storage = null) {
        if (pending) {
            return false
        }
        draft = storage
        pending = query
        reader.fetch(query)
        return true
    }

    // При уходе со страницы во время отправки успех всё равно снимает
    // черновик. Неизвестный результат и отказ оставляют текст для сверки.
    function complete(reply) {
        const query = pending
        if (!query) {
            return
        }

        if (draft && !reply.error) {
            if (query.kind === "comment") {
                draft.delete(query.source + ":" + query.id)
            } else if (query.kind === "create") {
                draft.createDraft = null
            }
        }

        draft = null
        pending = null
        finished(query, reply)
    }

    property Connections listener: Connections {
        target: writer.reader
        function onReceived(reply) {
            writer.complete(reply)
        }
    }
}
