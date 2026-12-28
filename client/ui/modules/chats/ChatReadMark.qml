import QtQuick

/**
 * Автоматически отмечает открытый разговор прочитанным, когда человек видит
 * конец ленты в активном окне. Решение пересматривается при возврате в окно,
 * открытии переписки, прокрутке к концу и после каждой сверки истории.
 *
 * Запись идёт по собственному каналу: общая очередь ChatSession и флаг busy
 * остаются свободными для отправки, остановки и ручных команд. Прочтение связано
 * с ревизией показанной истории: при конфликте лента перечитывается, и решение
 * принимается заново уже по новым сообщениям. Ответ, пришедший между показом
 * и записью, сохраняет метку непрочитанного.
 */
QtObject {
    id: mark
    required property var reader
    required property var session
    required property Pages pages
    required property int port
    required property bool connected
    required property bool foreground
    required property bool visible
    required property bool atEnd

    signal refreshList()

    readonly property var chat: session.selected
    readonly property string chatId: session.chatId
    // Ревизия берётся у показанной истории, а не у более свежей шапки карточки:
    // expectedRevision должен относиться к тому, что человек действительно видел.
    readonly property var shown: pages.chat
    readonly property bool loaded: !!shown && !pages.loading && !pages.failure
    /**
     * Последний ответ опознаётся по позиции и запуску. Появление следующего
     * ответа снимает ручную отметку «не прочитано», обновление той же ленты — нет.
     * Пересчитывается только после сверки вместе с шапкой: реплики приходят раньше.
     */
    property string reply: ""
    property string held: ""
    property string heldReply: ""
    // Успешно снятая отметка показанной ревизии: повторная сверка того же
    // состояния не шлёт запрос, даже если карточка уже получила более свежую шапку.
    property string handled: ""
    readonly property string shownKey: port + ":" + shown?.id + ":" + (shown?.revision || 0)
    readonly property bool heldHere: held === chatId && heldReply === reply
    readonly property bool eligible: connected && foreground && visible && atEnd && loaded
        && !pages.refreshing && shown.id === chatId && !!chat?.unread && !!shown.unread
        && shownKey !== handled && !heldHere && !retry.running

    property var pending: null
    property int attempts: 0
    property var own: null

    onChatIdChanged: {
        attempts = 0
        retry.stop()
    }
    onEligibleChanged: {
        if (eligible) {
            evaluate()
        }
    }
    Component.onCompleted: {
        own = reader.independent(mark)
        evaluate()
    }

    /**
     * Позиция и запуск последнего ответа отличают новый ответ от обновления
     * того же: повтор того же хода дополняет запись, не создавая новую реплику.
     */
    function fingerprint() {
        for (let i = pages.count - 1; i >= 0; --i) {
            const row = pages.get(i)
            if (row.role === "assistant") {
                return row.position + ":" + row.runId
            }
        }
        return ""
    }

    /**
     * Реплики приходят раньше шапки, а сессия принимает шапку по сигналу loaded.
     * Отпечаток последнего ответа и решение пересматриваем после показа, когда
     * показанная история и выбранная карточка соответствуют друг другу.
     */
    function sync() {
        reply = fingerprint()
        evaluate()
    }

    /**
     * Один запрос в полёте на канал. Пока ответ не получен, повторные сверки
     * того же состояния не создают вторую запись.
     */
    function evaluate() {
        if (!eligible || pending || !own) {
            return
        }
        const job = {chatId: shown.id, port: port, revision: shown.revision || 0}
        pending = job
        own.fetch({
            module: "chats",
            kind: "unread",
            chatId: job.chatId,
            value: false,
            revision: job.revision
        })
    }

    /**
     * Подтверждение относится к показанной ревизии: кроме метки меняется только
     * ревизия. Более свежая шапка, пришедшая через SSE, не откатывается. Список
     * карточек перечитывается для жирности, времени, счётчика и фильтра.
     *
     * Конфликт ревизии — штатная гонка: лента перечитывается, и решение
     * принимается заново. Остальные отказы и повторные конфликты уходят в паузу,
     * чтобы устойчивая ошибка не превращалась в непрерывную очередь запросов.
     */
    function complete(job, page) {
        pending = null
        // Ответ прежнего подключения не относится к текущему каналу.
        if (job.port !== port) {
            evaluate()
            return
        }
        // Отказ записи для уже закрытого или заменённого разговора не должен
        // задерживать паузой прочтение того, который открыт сейчас.
        if (page.error) {
            if (session.chatId !== job.chatId) {
                evaluate()
                return
            }
            attempts++
            if (page.error === "expired") {
                pages.refresh()
            }
            if (page.error !== "expired" || attempts > 1) {
                retry.interval = Math.min(1500 << Math.min(attempts - 1, 3), 12000)
                retry.restart()
            }
            return
        }

        attempts = 0
        retry.stop()
        const head = page.chat
        const current = session.selected
        if (head?.id === job.chatId) {
            handled = job.port + ":" + job.chatId + ":" + (job.revision || 0)
        }
        if (session.chatId === job.chatId && pages.chat?.id === job.chatId
                && head?.id === job.chatId && head.unread !== true && current
                && !(head.revision < current.revision)) {
            // Только следующая ревизия после условного PATCH подтверждает,
            // что изменилась одна метка. Более поздняя шапка может содержать
            // чужой ответ: её событие должно по-прежнему перечитать ленту.
            if (job.revision > 0 && pages.chat.revision === job.revision
                    && head.revision === job.revision + 1 && head.unread === false) {
                pages.chat = Object.assign({}, pages.chat, {
                    unread: false,
                    revision: head.revision
                })
            }
            session.selected = Object.assign({}, current, {
                unread: false,
                revision: head.revision || current.revision
            })
        }
        refreshList()
        evaluate()
    }

    property Timer retry: Timer {
        onTriggered: mark.evaluate()
    }
    property Connections listener: Connections {
        target: mark.own
        function onReceived(page) {
            if (mark.pending) {
                mark.complete(mark.pending, page)
            }
        }
        function onInvalidated() {
            mark.pending = null
        }
    }
    property Connections transcript: Connections {
        target: mark.pages
        // Решение по новым сообщениям принимается вслед за показом.
        function onLoaded(continuation) {
            if (!continuation) {
                Qt.callLater(mark.sync)
            }
        }
        // Повторное открытие или закрытие переписки снимает ручную отметку.
        function onChatChanged() {
            if (!mark.pages.chat) {
                mark.held = ""
                mark.heldReply = ""
                mark.handled = ""
            }
        }
    }
    /**
     * Ручная отметка из шапки или списка защищает только открытую ленту.
     * Берём отпечаток сразу, даже если сверка шапки ещё не сработала.
     */
    function hold(id) {
        if (id === chatId) {
            held = id
            heldReply = fingerprint()
            reply = heldReply
        }
    }

    property Connections actions: Connections {
        target: mark.session
        function onActionChanged() {
            const job = mark.session.action
            if (job?.kind === "unread" && job.value) {
                mark.hold(job.chatId)
            }
        }
    }
}
