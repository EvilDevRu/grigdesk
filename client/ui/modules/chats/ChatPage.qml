pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../state"

Item {
    id: area
    required property var readers
    required property var profile
    required property var appearance
    required property var labels
    required property var microphone
    required property Catalog catalog
    required property AppEvents events
    required property Operations operations
    required property int port
    required property bool foreground
    required property bool dialogOpen
    required property bool collapsed
    required property bool focusMode
    required property bool swiped
    required property int workspaceWidth
    required property int listWidth
    required property bool rail
    required property int railWidth

    readonly property var prefs: profile.prefs
    readonly property string language: prefs.language
    readonly property bool compact: workspaceWidth < 740
    readonly property bool localMode: port !== 0
    readonly property alias session: chatSession
    readonly property alias voice: dictation
    readonly property alias drafts: draftStore
    readonly property alias selected: chatSession.selected
    readonly property alias ready: chatSession.ready
    readonly property alias chatId: chatSession.chatId
    readonly property alias editorDialog: editor
    readonly property bool unreadOnly: browser.filter === "unread"
    readonly property int unread: chats.summary.unread || 0
    readonly property bool writing: chatSession.busy
    property date today: new Date()
    property bool firstLoad: true
    signal showThread()

    DraftStore {
        id: draftStore
        port: area.port
    }
    Dictation {
        id: dictation
        reader: area.readers.dictation
        microphone: area.microphone
        chatId: area.chatId
        drafts: draftStore
        active: area.foreground
        localMode: area.localMode
        onFailed: reason => area.events.problem(reason, false)
    }
    ChatSession {
        id: chatSession
        history: transcript
        writer: area.readers.writer
        monitor: area.readers.monitor
        drafts: draftStore
        catalog: area.catalog
        canSend: !area.localMode || chats.turnReady
        compactWindow: chats.compactWindow
        onStarted: area.events.problem("", false)
        onFailed: (reason, saved) => area.events.problem(reason, saved)
        onCommitted: kind => {
            if (editor.section === kind || editor.confirmation === kind) {
                editor.close()
            }
        }
        onCreated: row => {
            browser.clearScope()
            area.openChat(row)
        }
        onArchived: area.backToList()
        onRefreshList: browser.reload()
    }

    Operation {
        registry: area.operations
        running: chatSession.busy || dictation.busy
    }
    Operation {
        registry: area.operations
        running: !!chatSession.turn
        label: area.labels.running
        description: area.labels.runningElsewhere
        onActivate: {
            if (chatSession.turn) {
                area.openChat({id: chatSession.turn.chatId, title: area.labels.running})
            }
        }
    }

    Pages {
        id: chats
        objectName: "chats"
        reader: area.readers.list
        onLoaded: function(continuation) {
            if (area.firstLoad && !area.localMode && !area.compact && count && !continuation) {
                area.openChat(get(0))
            }
            area.firstLoad = false
        }
    }
    Pages {
        id: transcript
        objectName: "messages"
        reader: area.readers.history
    }

    Timer {
        interval: 60000
        running: true
        repeat: true
        onTriggered: {
            const now = new Date()
            if (now.toDateString() !== area.today.toDateString()) {
                area.today = now
            }
        }
    }

    /**
     * Дни определяются по местному календарю. В день перехода на летнее
     * время предыдущая полночь может отстоять от сегодняшней не на 24 часа.
     */
    function day(stamp) {
        const date = new Date(stamp).toDateString()
        if (date === today.toDateString()) {
            return "today"
        }
        const previous = new Date(today)
        previous.setDate(previous.getDate() - 1)
        return date === previous.toDateString() ? "yesterday" : "earlier"
    }

    /**
     * Ссылки и блоки команд берутся из открытого разговора. Выбор копирует
     * обычный текст, без навигации по URL или выполнения команды из сообщения.
     */
    function excerpts(page) {
        const pattern = page === "browser" ? /https?:\/\/[^\s<>()"`\]]+/gi
            : /^```(?:bash|sh|shell|zsh|powershell|console|cmd)\s*\r?\n([\s\S]*?)^```/gim
        const snippets = []
        for (let i = transcript.count - 1; i >= 0; --i) {
            const message = transcript.get(i)
            let match
            while ((match = pattern.exec(message.text)) !== null) {
                snippets.push({
                    title: (match[1] || match[0]).trim(),
                    detail: message.role === "user" ? labels.you : labels.assistant
                })
            }
        }
        return snippets
    }

    function toggleUnread() {
        browser.filter = unreadOnly ? "" : "unread"
        browser.reload()
    }

    function projectTitle(id) {
        return catalog.project(id)?.title || id || labels.noProject
    }

    function options(section) {
        editor.show(section)
    }

    function openChat(row) {
        showThread()
        chatSession.open(row, browser.archived)
        InputMethod.hide()
    }

    function backToList() {
        chatSession.clear()
        InputMethod.hide()
    }

    Connections {
        target: area.events
        function onToggleUnread() {
            area.toggleUnread()
        }

        function onProjectChats(id) {
            if (area.compact) {
                area.backToList()
            }
            browser.clearScope(id)
        }

        function onCompose(source) {
            editor.show("new", source)
        }

        function onConnectionChanged() {
            area.backToList()
            chats.summary = {}
            chats.turnReady = false
            chats.compactWindow = 0
            browser.clearScope()
        }
    }

    ChatOptions {
        id: editor
        desk: area
        projectFilter: browser.project
    }

    RowLayout {
        anchors.fill: parent
        spacing: 0

        ChatList {
            id: browser
            objectName: "sidebar"
            Layout.preferredWidth: area.compact ? area.workspaceWidth : area.listWidth + area.railWidth
            Layout.fillWidth: area.compact
            Layout.fillHeight: true
            visible: !area.focusMode
                && (area.compact ? !area.selected || area.swiped : !area.collapsed)
            desk: area
            pages: chats
        }
        Divider {
            objectName: "listDivider"
            visible: browser.visible && !area.compact
            Layout.fillHeight: true
            label: area.labels.listResize
            rightSide: false
            startWidth: area.listWidth
            onResizeTo: value => area.profile.resizePane("list",
                Math.min(area.workspaceWidth - area.railWidth - 404, Math.max(268, value)), false)
            onFinished: area.profile.resizePane("list", area.listWidth, true)
            onRestore: area.profile.resizePane("list", 0, true)
        }
        Conversation {
            id: room
            objectName: "conversation"
            Layout.fillWidth: true
            Layout.fillHeight: true
            visible: (!area.compact || (!!area.selected && !area.swiped))
            desk: area
            pages: transcript
        }
    }
}
