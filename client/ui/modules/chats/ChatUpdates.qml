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

    signal removed(string id)
    signal activityChangedForChat()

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

    function reconcile() {
        schedule(cards)
        if (chatId && historyVisible) {
            schedule(messages)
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

        if (event.history || event.gone || event.activity) {
            schedule(cards)
        }
        if (!chatId || event.id !== chatId) {
            return
        }
        if (event.gone) {
            removed(chatId)
            return
        }
        if (!historyVisible) {
            return
        }
        if (event.activity) {
            activityChangedForChat()
        }
        if (event.history && (!event.revision || event.revision > (history.chat?.revision || 0))) {
            schedule(messages)
        }
    }

    onConnectionChanged: restart()
    onChatIdChanged: messages.stop()
    // Счётчик нужен и в соседних разделах. Скрытая переписка получает
    // только одну сверку при возврате, сколько бы событий ни пришло.
    onHistoryVisibleChanged: {
        if (historyVisible && chatId) {
            schedule(messages)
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
        onTriggered: updates.history.refresh()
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
