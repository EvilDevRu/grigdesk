import QtQuick
import "../../state"

QtObject {
    id: receipt
    required property var reader
    required property bool connected
    property var pending: null
    property int attempts: 0

    signal settled(var job, string error)

    /**
     * Уточнение адресовано одному запуску. При обрыве проверяем только
     * доставку прежнего сообщения, даже если на экране уже другой разговор.
     */
    function accept(job, page) {
        attempts = 0
        pending = Object.assign({}, job, {messageId: page.messageId})
        inspect(page)
    }

    /**
     * Получение текста сервером и передача исполнителю происходят раздельно.
     * Отсутствие квитанции может быть временным, но не означает успех.
     */
    function inspect(page) {
        const job = pending
        const state = !page.error && page.messageId === job.messageId ? page.state : "checking"
        if (state === "forwarded" || state === "consumed") {
            pending = null
            settled(job, "")
        } else if (state === "failed") {
            pending = null
            settled(job, "chatNoteFailed")
        } else if (state === "unknown" || !job.messageId || attempts >= 30
                   || (state === "checking" && attempts >= 4)) {
            pending = null
            settled(job, "chatNoteUncertain")
        }
    }

    property OperationMonitor check: OperationMonitor {
        reader: receipt.reader
        interval: 900
        pollKind: "receipt"
        request: receipt.connected && receipt.pending ? {
            module: "chats",
            chatId: receipt.pending.chatId,
            runId: receipt.pending.runId,
            messageId: receipt.pending.messageId
        } : null
        onReceived: page => {
            receipt.attempts++
            receipt.inspect(page)
        }
    }
}
