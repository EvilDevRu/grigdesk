import QtQuick

QtObject {
    id: presence
    required property var reader
    required property string chatId
    required property int port
    property var live: null
    // Чужой запуск не опрашивается своим ходом: его шаги читаем из состояния
    // запуска, пока окно открыто и сервер выполняет ход.
    property bool following: false
    property bool reading: false
    property bool pending: false
    property bool mounted: false
    readonly property string target: mounted && port && chatId ? port + "/" + chatId : ""

    /**
     * Сначала отзываем статус прежнего разговора. До подтверждения сервером
     * у нового чата нет адресата для уточнения или права останавливать чужой ход.
     */
    function reset() {
        reader.reset()
        delay.stop()
        live = null
        pending = false
        reading = false
        if (target) {
            read()
        }
    }

    /**
     * Сервер может одновременно сообщить о запуске и о готовности канала.
     * Если ответ уже в пути, после него нужна одна сверка последнего состояния.
     */
    function refresh() {
        if (!target) {
            return
        }
        if (reading) {
            pending = true
        } else if (!delay.running || delay.interval > 120) {
            delay.interval = 120
            delay.restart()
        }
    }

    function read() {
        reading = true
        reader.fetch({module: "chats", kind: "active", chatId: chatId})
    }

    onTargetChanged: reset()
    Component.onCompleted: mounted = true

    property Timer delay: Timer {
        onTriggered: presence.read()
    }
    property Timer foreign: Timer {
        interval: 3000
        running: presence.following && !!presence.target
        onTriggered: presence.refresh()
    }
    property Connections listener: Connections {
        target: presence.reader
        function onReceived(page) {
            if (!presence.reading || (page.live && page.live.chatId !== presence.chatId)) {
                return
            }
            presence.reading = false
            presence.live = page.error ? null : page.live || null
            if (presence.pending) {
                presence.pending = false
                presence.refresh()
            } else if (page.error === "offline") {
                presence.delay.interval = 4000
                presence.delay.start()
            }
        }
    }
}
