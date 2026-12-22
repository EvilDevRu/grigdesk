import QtQuick
import "../../state"

// Запись принадлежит окну. Открытие чата не отменяет отправленное
// решение, переключение компьютера ждёт подтверждения от сервера.
Operation {
    id: writer

    required property var reader
    property var pending: null
    signal finished(var query, var result)

    running: !!pending

    function reason(code) {
        return code === "expired" ? "pipeExpired" : code === "rejected" ? "pipeRejected" : code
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
            writer.pending = null
            if (query) {
                writer.finished(query, reply)
            }
        }
    }
}
