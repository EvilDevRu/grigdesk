import QtQuick

// Один запрос сохраняется при переходе из Telegram во «Входящие» и обратно.
// При потере связи результат неизвестен. Секрет не попадает в pending.
Operation {
    id: writer
    required property var reader
    required property bool available
    property var pending: null
    property var storage: null
    signal finished(var query, var result)
    running: !!pending

    // Ссылка на память формы переживает выгрузку страницы. Убираем
    // несохранённый черновик только после подтверждения записи сервером.
    function submit(query, secret = "", memory = null) {
        if (pending || !available) {
            return false
        }
        storage = memory
        pending = query
        if (secret) {
            if (!reader.login(query, secret)) {
                storage = null
                pending = null
                return false
            }
        } else {
            reader.fetch(query)
        }
        return true
    }

    // Снимаем операцию до уведомления экрана, чтобы он мог перечитать данные.
    // Черновик удаляем только при подтверждённой записи.
    function complete(reply) {
        const query = pending
        if (!query) {
            return
        }

        if (storage && !reply.error) {
            storage.draft = null
        }
        storage = null
        pending = null
        finished(query, reply)
    }

    onAvailableChanged: {
        if (!available && pending) {
            const task = pending.module === "inbox" && pending.kind === "task"
            reader.reset()
            complete({error: task ? "inboxUncertain" : "expired"})
        }
    }

    property Connections listener: Connections {
        target: writer.reader
        function onReceived(reply) {
            writer.complete(reply)
        }
    }
}
