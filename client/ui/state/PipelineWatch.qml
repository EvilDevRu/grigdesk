import QtQuick

// Доска и очередь конвейера открываются по очереди в одной панели.
// Ожидание общего потока принадлежит только открытому разделу.
QtObject {
    id: watch
    required property var reader
    required property bool active

    signal invalidated()

    function subscribe() {
        reader.fetch({
            module: "pipeline",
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

        // Go объединяет серию событий в одно и возвращает ответ по таймауту
        // при тишине. При обрыве повторяем подписку только после паузы.
        function onReceived(result) {
            if (!watch.active) {
                return
            }

            if (result.error) {
                watch.retry.restart()
            } else {
                watch.subscribe()
            }

            watch.invalidated()
        }
    }
    property Timer retry: Timer {
        interval: 15000
        onTriggered: {
            watch.subscribe()
            watch.invalidated()
        }
    }
}
