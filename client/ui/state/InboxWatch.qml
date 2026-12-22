import QtQuick

// Только открытый раздел Telegram или «Входящие» владеет общей подпиской.
// Повторяем только подписку. После разрыва владелец сверяет свежий снимок.
QtObject {
    id: watch
    required property var reader
    required property bool active
    signal invalidated()

    function subscribe() {
        reader.fetch({
            module: "inbox",
            kind: "watch"
        })
    }

    onActiveChanged: {
        if (active) {
            subscribe()
        } else {
            retry.stop()
            reader.reset()
        }
    }

    property Connections listener: Connections {
        target: watch.reader
        function onReceived(reply) {
            if (!watch.active) {
                return
            }
            if (reply.error) {
                retry.restart()
                return
            }

            watch.subscribe()
            if (reply.changed) {
                watch.invalidated()
            }
        }
    }
    property Timer retry: Timer {
        id: retry
        interval: 5000
        onTriggered: {
            watch.subscribe()
            watch.invalidated()
        }
    }
}
