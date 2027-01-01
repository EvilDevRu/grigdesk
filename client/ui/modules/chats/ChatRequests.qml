import QtQuick
import "../../state"

// У очереди собственный канал PageReader на всё окно. Ни выбранный чат,
// ни открытый раздел не участвуют в выборе адресата решения.
QtObject {
    id: requests

    required property var reader
    required property var markdown
    required property int port
    required property bool active
    readonly property NotificationQueue queue: NotificationQueue {
        onItemsChanged: requests.trimDrafts()
    }
    // Учитываем все открытые запросы чата, даже если его тосты уже скрыты.
    readonly property var waitingIds: new Set(queue.items.map(row => row.chatKey).filter(Boolean))
    readonly property bool online: initialized && active && port !== 0
    readonly property bool canAnswer: online && !sending && !failure && !stale
    property bool initialized: false
    property bool loading: false
    property bool stale: true
    property bool pending: false
    property string sending: ""
    property string failure: ""
    property var drafts: new Map()

    signal failed(string reason)

    /**
     * У колокольчика и чата общие ответы на одну версию анкеты. Их храним
     * только в памяти окна, отдельно от текста сообщения и вложений.
     */
    function edit(entry, index, field) {
        if (!queue.items.some(row => row.key === entry.key)) {
            return
        }

        const fields = (drafts.get(entry.key) || []).slice()
        fields[index] = field
        drafts = new Map(drafts).set(entry.key, fields)
    }

    /**
     * При смене машины, версии или закрытии вопроса с другого устройства
     * забываем ввод вместе с соответствующей записью очереди.
     */
    function trimDrafts() {
        if (drafts.size) {
            const keys = new Set(queue.items.map(row => row.key))
            drafts = new Map(Array.from(drafts).filter(([key]) => keys.has(key)))
        }
    }

    /**
     * При подтверждении формы вместо имени инструмента бывает только
     * источник. Оба приходят от сервера как текст и не являются ключами перевода.
     */
    function subject(item, labels) {
        if (item.kind === "ssh") {
            return labels.requestSshCommand
        }

        const name = item.kind !== "question" ? labels.requestPermission
            : item.questions?.length > 1 ? labels.requestQuestions : labels.requestQuestion
        const tool = item.tool || item.source

        return tool ? name + " · " + tool : name
    }

    /**
     * Отключение блокирует кнопки до новой сверки. При возврате на ту же
     * машину помним скрытые тосты, смена порта полностью очищает очередь.
     */
    function restart() {
        reader.reset()
        retry.stop()
        loading = false
        stale = true
        pending = false
        sending = ""
        failure = ""
        refresh()
    }

    /**
     * Схлопываем события во время чтения. Во время записи даже событие
     * собственного решения не должно вытеснить её результат из PageReader.
     */
    function refresh() {
        if (!online || sending) {
            return
        }
        if (loading) {
            pending = true
            return
        }

        retry.stop()
        loading = true
        reader.fetch({
            module: "chats",
            kind: "waiting"
        })
    }

    /**
     * При смене запроса старая карточка теряет право отправки. Отменить
     * можно только чтение, после записи всегда будет новая сверка.
     */
    function send(item, reply) {
        if (!canAnswer || !queue.items.some(row => row.key === item.key)) {
            return
        }

        if (loading) {
            reader.reset()
            loading = false
            pending = false
        }

        sending = item.key
        reader.fetch({
            module: "chats",
            kind: "reply",
            requestId: item.pid,
            reply: Object.assign({}, reply, {expectedVersion: item.version})
        })
    }

    /**
     * Разовое решение для простой карточки. В форме без полей выбор
     * ограничен исходными действиями, постоянный допуск не запрашиваем.
     */
    function decide(item, allow) {
        if (item.kind === "ssh") {
            send(item, {origin: "ssh", allow})
        } else if (item.kind === "permission") {
            send(item, {allow})
        } else if (item.kind === "confirmation" && item.actions) {
            const action = allow ? "accept" : item.actions.includes("decline") ? "decline" : "cancel"

            if (item.actions.includes(action)) {
                send(item, {action})
            }
        }
    }

    /**
     * Не повторяем отправку при обрыве связи. Окончательный отказ и смена
     * версии тоже требуют перечитать очередь перед следующим нажатием.
     */
    function finish(error) {
        const key = sending

        if (!error || error === "expired") {
            queue.remove(key)
        }
        if (error) {
            stale = true
            failed(error === "expired" ? "requestExpired" : "requestFailed")
        }

        sending = ""
        refresh()
    }

    /**
     * Если пока шло чтение пришло событие, этот ответ может содержать уже
     * закрытый запрос. Публикуем только следующий целый снимок.
     */
    function receive(page) {
        if (sending) {
            finish(page.error)
            return
        }
        if (!loading || !online) {
            return
        }

        loading = false
        if (pending) {
            pending = false
            refresh()
            return
        }

        failure = page.error || ""
        if (failure) {
            if (failure === "access") {
                queue.sync([])
            }
            retry.restart()
            return
        }

        stale = false
        queue.sync(page.rows.map(row => Object.assign({}, row, {
            key: row.pid + "/" + row.version
        })))
    }

    Component.onCompleted: initialized = true
    onPortChanged: {
        queue.sync([])
        if (initialized) {
            restart()
        }
    }
    onOnlineChanged: restart()

    property Timer retry: Timer {
        interval: 5000
        onTriggered: requests.refresh()
    }
    property Connections listener: Connections {
        target: requests.reader
        function onReceived(page) {
            requests.receive(page)
        }
    }
}
