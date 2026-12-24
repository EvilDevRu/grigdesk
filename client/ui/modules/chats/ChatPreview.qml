import QtQuick

QtObject {
    id: preview
    required property var reader
    required property string chatId
    required property int port
    property bool reading: false
    readonly property bool available: !!port && !!chatId && !reading
    signal problem(string reason)

    /**
     * Только явное нажатие читает HTML. Отдельная очередь оставляет на месте
     * историю и курсор пагинации, даже если сервер долго отдаёт файл.
     */
    function open(path) {
        if (!available) {
            return
        }
        reading = true
        problem("")
        reader.fetch({module: "chats", kind: "visualization", chatId: chatId, text: path})
    }

    /**
     * После перехода в другой разговор, закрытия вкладки или смены машины
     * запоздавший ответ не должен открывать внешнее окно поверх нового контекста.
     */
    function cancel() {
        if (reading) {
            reading = false
            reader.reset()
        }
    }

    onChatIdChanged: cancel()
    onPortChanged: cancel()
    Component.onDestruction: cancel()

    property Connections listener: Connections {
        target: preview.reader
        function onInvalidated() {
            preview.reading = false
        }
        function onReceived(page) {
            if (!preview.reading) {
                return
            }
            preview.reading = false
            if (page.error || !page.previewUrl || !preview.reader.openWebLink(page.previewUrl)) {
                preview.problem("chatVisualizationMissing")
            }
        }
    }
}
