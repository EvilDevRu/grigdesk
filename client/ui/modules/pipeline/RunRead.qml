import QtQuick

QtObject {
    id: channel

    required property var reader
    property var query: null
    property var reply: null
    property string error: ""
    readonly property bool busy: !!query
    signal finished(var request, var result)

    function cancel() {
        reader.reset()
        query = null
    }

    function reset() {
        cancel()
        reply = null
        error = ""
    }

    // Чтение по новому адресу отзывает предыдущий запрос в PageReader.
    // Фоновое обновление одного адреса сохраняет прокрутку и последний ответ.
    function load(request, keep = false) {
        if (!keep) {
            reset()
        } else if (busy) {
            return
        }
        query = request
        reader.fetch(request)
    }

    // Только при сетевом сбое сохраняем прежний видимый снимок.
    // Каждое последующее решение проверяет отсутствие ошибки отдельно.
    function accept(result) {
        if (!query) {
            return
        }
        const request = query
        query = null
        error = result.error || ""
        if (!error) {
            reply = result
        } else if (error !== "offline") {
            reply = null
        }
        finished(request, result)
    }

    property Connections listener: Connections {
        target: channel.reader
        function onReceived(result) {
            channel.accept(result)
        }
    }
}
