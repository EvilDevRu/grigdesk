import QtQuick
import "../../state"

// Запись принадлежит окну. Открытие чата не отменяет отправленное
// решение, переключение компьютера ждёт подтверждения от сервера.
Operation {
    id: writer

    required property var reader
    property var pending: null
    property var runnerRetries: []
    signal finished(var query, var result)

    running: !!pending

    function reason(code) {
        return code === "expired" ? "pipeExpired" : code === "rejected" ? "pipeRejected" : code
    }

    function forget(requestId) {
        runnerRetries = runnerRetries.filter(item => item.change.requestId !== requestId)
    }

    // До ответа остаётся ровно одна отправленная команда. Даже
    // повторное нажатие в том же кадре не отправит вторую копию.
    function submit(query) {
        if (pending) {
            return false
        }
        pending = query
        reader.fetch(query)
        return true
    }

    property Connections listener: Connections {
        target: writer.reader

        // Сначала освобождаем операцию окна. Потребитель ответа
        // сможет сразу запросить новый снимок этой попытки.
        function onReceived(reply) {
            const query = writer.pending
            if (query?.kind === "runnerSave") {
                writer.forget(query.change.requestId)
                if (reply.retry) {
                    const retry = Object.assign({}, query, {change: reply.retry})
                    writer.runnerRetries = writer.runnerRetries.concat(retry)
                }
            }
            writer.pending = null
            if (query) {
                writer.finished(query, reply)
            }
        }
    }
}
