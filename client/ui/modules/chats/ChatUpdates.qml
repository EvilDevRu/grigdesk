import QtQuick

QtObject {
    id: updates
    required property var feed
    required property int port
    required property bool active
    required property bool historyVisible
    required property Pages list
    required property Pages history
    readonly property string chatId: history.query.chatId || ""
    readonly property int connection: initialized && active ? port : 0
    property bool initialized: false
    property int backoff: 1500
    property double pendingRevision: 0

    signal removed(string id)
    signal activityChangedForChat()
    signal requestsInvalidated()
    // Общая активность подключения: старт, очередь, завершение любого хода
    // и удаление карточки. Нужна индикатору работающих чатов до отбора по чату.
    signal activityChanged()

    /**
     * Подписка привязана к выбранной машине. На другом порту может быть
     * такой же id разговора, поэтому сбрасываем и запланированные чтения.
     */
    function restart() {
        feed.reset()
        retry.stop()
        cards.stop()
        messages.stop()
        repair.stop()
        backoff = 1500
        if (connection) {
            subscribe()
        }
    }

    function subscribe() {
        feed.fetch({module: "chats", kind: "watch"})
    }

    /**
     * Ограничиваем частоту чтений, сохраняя последнюю правку в серии.
     * Таймер начинается с первого события, непрерывный поток не отложит чтение навсегда.
     */
    function schedule(timer) {
        if (connection && !timer.running) {
            timer.start()
        }
    }

    /**
     * Пакет событий требует не менее самой свежей ревизии в нём.
     * После переподключения или события без номера сверка обязательна.
     */
    function scheduleHistory(revision = 0) {
        if (!messages.running || !revision) {
            pendingRevision = revision
        } else if (pendingRevision) {
            pendingRevision = Math.max(pendingRevision, revision)
        }
        schedule(messages)
    }

    /**
     * Сверка после подключения обновляет запросы и активность всех чатов,
     * а историю и состояние ввода запрашиваем только для видимой переписки.
     */
    function reconcile() {
        schedule(cards)
        requestsInvalidated()
        activityChanged()

        if (chatId && historyVisible) {
            scheduleHistory()
            activityChangedForChat()
        }
    }

    /**
     * Событие не заменяет карточку или ленту. Отбор и порядок списка
     * проверяются сервером, а за историей обращаемся лишь для выбранного чата.
     */
    function receive(event) {
        if (!connection) {
            return
        }
        if (event.error || event.end) {
            retry.interval = backoff
            backoff = Math.min(backoff * 2, 15000)
            retry.restart()
            return
        }
        if (event.sync) {
            backoff = 1500
            reconcile()
            return
        }

        if (event.requests) {
            requestsInvalidated()

            if (list.query.filter === "waiting") {
                schedule(cards)
            }

            return
        }
        if (event.history || event.gone || event.activity) {
            schedule(cards)
        }
        // События других разговоров доходят до общего индикатора до отбора по чату.
        if (event.activity || event.gone) {
            activityChanged()
        }
        // Удаление снимает и локальный черновик, даже если на экране другой чат.
        if (event.gone && event.id) {
            removed(event.id)
            return
        }
        if (!chatId || event.id !== chatId || !historyVisible) {
            return
        }
        if (event.activity) {
            activityChangedForChat()
        }
        if (event.history && (!event.revision || event.revision > (history.chat?.revision || 0))) {
            scheduleHistory(event.revision || 0)
        }
    }

    onConnectionChanged: restart()
    onChatIdChanged: messages.stop()
    // Список обновляется и в соседних разделах. Скрытая переписка получает
    // только одну сверку при возврате, сколько бы событий ни пришло.
    onHistoryVisibleChanged: {
        if (historyVisible && chatId) {
            scheduleHistory()
        } else {
            messages.stop()
        }
    }
    Component.onCompleted: initialized = true

    property Connections listener: Connections {
        target: updates.feed
        function onReceived(packet) {
            updates.receive(packet)
        }
    }
    property Connections listErrors: Connections {
        target: updates.list
        function onRefreshFailed() {
            updates.schedule(updates.repair)
        }
    }
    property Connections historyErrors: Connections {
        target: updates.history
        function onRefreshFailed() {
            updates.schedule(updates.repair)
        }
        function onMissing(id) {
            if (id === updates.chatId) {
                updates.removed(id)
                updates.schedule(updates.cards)
            }
        }
    }

    property Timer cards: Timer {
        interval: 450
        onTriggered: updates.list.refresh()
    }
    property Timer messages: Timer {
        interval: 180
        onTriggered: {
            // За время таймера могло прийти подтверждение собственного прочтения.
            if (!updates.pendingRevision || updates.pendingRevision > (updates.history.chat?.revision || 0)) {
                updates.history.refresh()
            }
        }
    }
    property Timer repair: Timer {
        interval: 4000
        onTriggered: updates.reconcile()
    }
    property Timer retry: Timer {
        onTriggered: {
            updates.reconcile()
            updates.subscribe()
        }
    }
}
