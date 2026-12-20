pragma ComponentBehavior: Bound
import QtQuick

QtObject {
    id: session
    required property var reader
    required property int port
    required property string chatId
    required property bool watching
    required property bool running

    property string target: ""
    property var tabs: []
    property string selected: ""
    property bool selectionLost: false
    property string readFailure: ""
    property string actionFailure: ""
    readonly property string failure: readFailure || actionFailure
    property string pending: ""
    property string requestedTab: ""
    property string frameId: ""
    property string image: ""
    property bool mounted: false
    readonly property bool server: target === "server"
    readonly property bool busy: pending !== ""
    readonly property bool writing: busy && !["status", "frame"].includes(pending)
    readonly property var tab: tabs.find(item => item.tabId === selected) || null
    readonly property var chatTab: tabs.find(item => item.kind === "chat" && item.key === chatId)
    readonly property bool canInput: watching && !!tab?.paused && !tab.busy && !!frameId && !busy
    readonly property bool active: mounted && port !== 0 && (watching || running)

    /**
     * На смене порта и вкладки удаляем старый кадр до следующего запроса.
     * Поступивший поздно ответ не получает право ввода на другую страницу.
     */
    function clearFrame() {
        frameId = ""
        image = ""
    }

    function clearFailure() {
        readFailure = ""
        actionFailure = ""
    }

    function reset() {
        reader.reset()
        pending = ""
        requestedTab = ""
        selected = ""
        selectionLost = false
        tabs = []
        target = ""
        clearFailure()
        clearFrame()
        refresh()
    }

    function choose(id) {
        if (writing || id === selected) {
            return
        }
        clearFailure()
        selectionLost = false
        selected = id
        clearFrame()
        if (!busy && watching && tab) {
            send("frame")
        }
    }

    function refresh() {
        if (mounted && port !== 0 && (watching || running) && !busy) {
            send("status")
        }
    }

    /**
     * Сохраняем только вид команды и идентификатор вкладки. Секреты из поля
     * ручного ввода передаются один раз без записи в историю или профиль.
     */
    function send(kind, values = {}) {
        if (!mounted || !port || busy) {
            return false
        }

        const query = { module: "browser", kind: kind }
        if (kind === "mode") {
            query.previous = target
            query.enabled = !server
        } else if (kind === "prepare") {
            query.chatId = chatId
            query.url = values.url
        } else if (kind !== "status") {
            if (!tab || !watching) {
                return false
            }
            query.tabId = tab.tabId
            if (["pause", "resume", "close"].includes(kind)) {
                query.pageEpoch = tab.pageEpoch
                query.grantEpoch = tab.grantEpoch
            } else if (kind !== "frame") {
                if (!canInput) {
                    return false
                }
                Object.assign(query, values)
                query.frameId = frameId
                frameId = ""
            }
        }

        pending = kind
        requestedTab = query.tabId || ""
        if (writing) {
            clearFailure()
        }
        reader.fetch(query)
        return true
    }

    /**
     * При первом открытии отдаём приоритет вкладке текущего чата. Если выбранная
     * исчезла, не переносим её изображение на следующую в списке.
     */
    function receiveList(page) {
        const previous = tab
        target = page.target
        tabs = Array.from(page.tabs || [])
        if (previous?.grantEpoch !== tab?.grantEpoch || previous?.pageEpoch !== tab?.pageEpoch) {
            clearFrame()
        }
        if (!tab) {
            clearFrame()
            selectionLost = tabs.length > 0 && (selectionLost || !!selected)
            selected = selectionLost ? "" : chatTab?.tabId || tabs[0]?.tabId || ""
        }
        if (watching && tab) {
            send("frame")
        }
    }

    /**
     * После записи обновляем список и кадр, саму запись не повторяем.
     * Пока панель закрыта или выгружена, оставляем только сведения о вкладках.
     */
    function receive(page) {
        const kind = pending
        pending = ""
        if (!kind || (kind === "frame" && (!watching || requestedTab !== selected))) {
            return
        }
        if (page.error) {
            clearFrame()
            if (kind === "status") {
                tabs = []
                target = ""
                readFailure = page.error === "expired" ? "browserUnsupported" : page.error
            } else if (kind === "frame") {
                readFailure = page.error === "expired" ? "browserStale" : page.error
            } else {
                actionFailure = actionError(kind, page.error)
            }
            return
        }

        if (kind === "status") {
            readFailure = ""
            receiveList(page)
            return
        }
        if (kind === "frame") {
            if (page.tab?.tabId === selected) {
                tabs = tabs.map(item => item.tabId === selected ? page.tab : item)
                image = "data:image/jpeg;base64," + page.data
                frameId = page.frameId
            }
            return
        }
        if (kind === "prepare") {
            selectionLost = false
            selected = page.tab.tabId
        }
        if (kind === "mode") {
            target = page.target
            selectionLost = false
            selected = ""
            tabs = []
        }
        if (["pause", "resume", "prepare", "close", "mode"].includes(kind)) {
            clearFrame()
        }
        refresh()
    }

    /**
     * Следующий снимок подтверждает состояние страницы, но не успех предыдущего
     * действия. Сообщение остаётся до обновления, нового действия или выбора.
     */
    function actionError(kind, error) {
        if (error === "access") {
            return error
        }
        if (kind === "mode") {
            return error === "expired" ? "browserModeChanged" : "browserModeFailed"
        }
        if (kind === "prepare") {
            return "browserPrepareFailed"
        }
        if (error === "expired") {
            return "browserStale"
        }
        return error === "offline" ? "browserUnknown" : error
    }

    onPortChanged: {
        if (mounted) {
            reset()
        }
    }
    onWatchingChanged: {
        if (!watching) {
            clearFrame()
        } else {
            refresh()
        }
    }
    onRunningChanged: refresh()
    Component.onCompleted: {
        mounted = true
        refresh()
    }

    property Connections listener: Connections {
        target: session.reader
        function onReceived(page) {
            session.receive(page)
        }
    }
    property Timer polling: Timer {
        interval: session.watching ? 1500 : 3000
        repeat: true
        running: session.active && !session.busy && session.failure !== "browserUnsupported"
        onTriggered: session.refresh()
    }
}
