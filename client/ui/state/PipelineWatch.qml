import QtQuick

// Сводка окна, очередь и доска используют одно ожидание общего потока.
// При смене компьютера старый запрос и отложенный повтор теряют силу.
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

    function restart() {
        retry.stop()
        reader.reset()
        if (active) {
            subscribe()
        }
    }

    onActiveChanged: restart()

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
