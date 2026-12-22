import QtQuick

QtObject {
    id: code

    required property var reader

    property var value: null
    property double deadline: 0
    property int seconds: 0
    property bool copied: false

    readonly property bool available: !!value
    readonly property string remaining: Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0")

    signal expired()

    // Время сервера и телефона может отличаться. Берём выданную длительность,
    // дальнейший отсчёт не зависит от изменения системных часов.
    function show(info) {
        copied = false
        deadline = reader.monotonicMs() + info.expiresInMs
        seconds = Math.ceil(info.expiresInMs / 1000)
        value = info
    }

    // Вне места выдачи не храним строку, изображение и номер попытки.
    // Буфер обмена меняется только по отдельному действию человека.
    function clear() {
        value = null
        seconds = 0
        deadline = 0
        copied = false
    }

    // Таймер может опоздать из-за фонового режима или занятости окна.
    // Перед записью в буфер всегда сверяем срок повторно.
    function valid() {
        if (!value) {
            return false
        }

        seconds = Math.ceil((deadline - reader.monotonicMs()) / 1000)
        if (seconds <= 0) {
            clear()
            expired()
            return false
        }

        return true
    }

    function copy() {
        if (valid()) {
            reader.copy(value.text)
            copied = true
        }
    }

    property Timer clock: Timer {
        repeat: true
        interval: 250
        running: code.available
        onTriggered: code.valid()
    }
}
