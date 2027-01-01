import QtQuick

QtObject {
    id: channel

    required property var reader
    property var query: null
    property var display: null
    property bool confirmed: false
    readonly property var reply: confirmed ? display : null
    property string error: ""
    readonly property bool busy: !!query
    signal finished(var request, var result)

    function cancel() {
        reader.reset()
        query = null
    }

    // У того же открытого материала можно оставить текст на время чтения.
    // Прежнее основание решения при этом сразу становится недоступным.
    function reset(keepDisplay = false) {
        cancel()
        confirmed = false
        if (!keepDisplay) {
            display = null
        }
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
        const previousSnapshot = display?.snapshotId || ""
        reader.fetch(Object.assign({}, request, {previousSnapshot}))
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
            if (!result.unchanged) {
                display = result
            }
            confirmed = true
        } else if (error !== "offline" || !confirmed) {
            confirmed = false
            display = null
        }
        finished(request, result.unchanged ? reply : result)
    }

    property Connections listener: Connections {
        target: channel.reader
        function onReceived(result) {
            channel.accept(result)
        }
    }
}
