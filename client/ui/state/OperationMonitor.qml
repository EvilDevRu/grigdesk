import QtQuick

QtObject {
    id: watcher
    required property var reader
    required property var request
    property bool waiting: false
    property int interval: 1800
    property string pollKind: "poll"
    signal received(var page)

    /**
     * Одноразовый таймер заводится заново после ответа. Управляющая команда
     * использует ту же очередь и откладывает автоматический опрос до ответа.
     */
    function send(command) {
        if (!request) {
            return
        }
        delay.stop()
        waiting = true
        reader.fetch(Object.assign({}, request, {kind: command}))
    }

    onRequestChanged: {
        if (waiting) {
            reader.reset()
            waiting = false
        }
        if (request) {
            delay.restart()
        } else {
            delay.stop()
        }
    }

    property Timer delay: Timer {
        interval: watcher.interval
        onTriggered: watcher.send(watcher.pollKind)
    }

    property Connections listener: Connections {
        target: watcher.reader
        ignoreUnknownSignals: true

        function onInvalidated() {
            watcher.waiting = false
            if (watcher.request) {
                watcher.delay.restart()
            }
        }

        function onReceived(page) {
            if (watcher.request && watcher.waiting) {
                watcher.waiting = false
                watcher.received(page)
                if (watcher.request && !watcher.waiting) {
                    watcher.delay.restart()
                }
            }
        }
    }
}
