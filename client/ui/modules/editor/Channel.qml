import QtQuick

QtObject {
    id: channel
    required property var reader
    property var success: null
    property var failure: null
    readonly property bool busy: success !== null

    /**
     * PageReader пропускает вытесненные ответы. Обработчик привязан
     * только к последнему запросу этого вида в текущей рабочей копии.
     */
    function start(query, done, failed) {
        success = done
        failure = failed
        reader.fetch(query)
    }

    function reset() {
        reader.reset()
        success = null
        failure = null
    }

    property Connections listener: Connections {
        target: channel.reader

        /**
         * Сначала освобождаем очередь. Обработчик вправе сразу отправить следующую
         * команду того же типа, например при сохранении нескольких вкладок.
         */
        function onReceived(reply) {
            const handler = reply.error ? channel.failure : channel.success
            channel.success = null
            channel.failure = null
            if (handler) {
                handler(reply.error || reply.data)
            }
        }
    }
}
