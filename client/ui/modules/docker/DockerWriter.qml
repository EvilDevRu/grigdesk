import QtQuick
import "../../state"

// Подтверждённая команда переживает скрытие панели. Используем общий
// реестр операций, чтобы до ответа нельзя было переключить сервер.
Operation {
    id: writer
    required property var reader
    property var pending: null
    property var result: null
    readonly property string problem: result?.error || (partial ? "dockerPartial" : "")
    readonly property bool partial: !!result?.results?.some(row => !row.ok)
        || Object.values(result?.report || {}).some(row => !!row.error)
    signal finished(var reply)
    running: !!pending

    // Не заменяем запрос в работе новой командой из другой панели.
    // Флаг подтверждения выставляет только этот обработчик принятого диалога.
    function submit(query) {
        if (pending) {
            return
        }
        result = null
        pending = Object.assign({}, query, {
            module: "docker",
            confirmed: true
        })
        reader.fetch(pending)
    }

    property Connections listener: Connections {
        target: writer.reader
        function onReceived(reply) {
            if (writer.pending) {
                writer.result = reply
                writer.pending = null
                writer.finished(reply)
            }
        }
    }
}
