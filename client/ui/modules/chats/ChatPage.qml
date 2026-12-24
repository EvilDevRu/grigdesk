pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../state"
import "../../services"
import "../../theme"

FocusScope {
    id: area
    required property var readers
    required property var browserSession
    required property var profile
    required property var appearance
    required property var labels
    required property var microphone
    required property bool multimedia
    property bool sshAvailable: false
    required property Catalog catalog
    required property AppEvents events
    required property Operations operations
    required property int port
    required property bool connected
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
    property bool inEditor: false
    property var editorScope: null
    property var treeDetails: []
    required property var newTree
    readonly property bool compact: inEditor || workspaceWidth < Skin.limits.split
    readonly property bool localMode: port !== 0
    readonly property alias session: chatSession
    readonly property alias voice: dictation
    readonly property alias drafts: draftStore
    readonly property alias selected: chatSession.selected
    readonly property alias ready: chatSession.ready
    readonly property alias chatId: chatSession.chatId
    readonly property alias media: room.media
    readonly property var editorDialog: media.dialog.visible ? media.dialog
        : treePicker.visible ? treePicker : controlPanel.visible ? controlPanel : editor
    readonly property alias trees: treePicker
    readonly property alias controls: controlPanel
    readonly property alias modelHistory: favorites
    readonly property alias words: chatLabels
    readonly property alias preview: chatPreview
    readonly property bool unreadOnly: browser.filter === "unread"
    readonly property int unread: chats.summary.unread || 0
    readonly property bool writing: chatSession.busy
    property date today: new Date()
    property bool firstLoad: true
    signal showThread()
    signal answered()
    signal hideAgent()

    ChatLabels {
        id: chatLabels
        labels: area.labels
        localMode: area.localMode
    }
    ModelHistory {
        id: favorites
        port: area.port
        profile: area.profile
    }
    DraftStore {
        id: draftStore
        port: area.port
    }
    ChatPreview {
        id: chatPreview
        reader: area.readers.chatPreview
        chatId: area.chatId
        port: area.foreground && area.connected ? area.port : 0
        onProblem: reason => area.events.problem(reason, false)
    }
    Dictation {
        id: dictation
        reader: area.readers.dictation
        microphone: area.microphone
        chatId: area.chatId
        drafts: draftStore
        active: area.foreground && area.connected
        localMode: area.localMode
        onFailed: reason => area.events.problem(reason, false)
    }
    ChatSession {
        id: chatSession
        history: transcript
        writer: area.readers.writer
        monitor: area.readers.monitor
        receiptReader: area.readers.chatReceipt
        live: presence.live
        inTurnReady: chats.inTurnReady
        drafts: draftStore
        catalog: area.catalog
        connected: area.connected
        canSend: !area.localMode || chats.turnReady
        compactWindow: chats.compactWindow
        onSelectedChanged: {
            if (selected?.modelRef?.provider && selected?.modelRef?.model) {
                favorites.remember(area.catalog.key(selected.modelRef))
            }
        }
        onStarted: area.events.problem("", false)
        onAnswered: area.answered()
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
        onRefreshList: chats.refresh()
        onRefreshActivity: presence.refresh()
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
        keepPosition: room.readingEarlier
    }

    ChatUpdates {
        id: updates
        port: area.port
        active: area.connected && (Qt.platform.os !== "android" || Application.state === Qt.ApplicationActive)
        historyVisible: area.visible
        feed: area.readers.chatWatch
        list: chats
        history: transcript
        onActivityChangedForChat: presence.refresh()
        onRemoved: id => {
            if (area.chatId === id) {
                if (editor.section !== "new") {
                    editor.close()
                }
                area.backToList()
            }
        }
    }
    ChatPresence {
        id: presence
        reader: area.readers.chatStatus
        port: area.visible && chats.inTurnReady ? updates.connection : 0
        chatId: area.chatId
    }

    Timer {
        interval: 60000
        running: true
        repeat: true
        onTriggered: {
            const now = new Date()
            if (!Format.sameDate(now, area.today)) {
                area.today = now
            }
        }
    }

    function setCompactWindow(limit) {
        chats.compactWindow = limit
    }

    function day(stamp) {
        return Format.day(stamp, today)
    }

    /**
     * Ссылки и блоки команд берутся из открытого разговора как обычный текст.
     * Для навигации по ссылке требуется отдельное действие в панели.
     */
    function excerpts(page) {
        const snippets = []
        for (let i = transcript.count - 1; i >= 0; --i) {
            const message = transcript.get(i)
            const texts = [message.text]
            for (let j = message.progress.count - 1; j >= 0; --j) {
                const step = message.progress.get(j)
                if (step.explanation) {
                    texts.push(step.title)
                }
            }

            for (const source of texts) {
                for (const text of Format.excerpts(page, source)) {
                    snippets.push({
                        title: text,
                        detail: message.role === "user" ? labels.you : labels.assistant
                    })
                }
            }
        }
        return snippets
    }

    /**
     * Сервер мог принять сообщения с другой машины во время обрыва.
     * Перечитываем показанные данные даже при отсутствии ошибок запросов.
     */
    function recover() {
        updates.reconcile()
    }

    function toggleUnread() {
        browser.filter = unreadOnly ? "" : "unread"
        browser.reload()
    }

    function projectTitle(id) {
        return catalog.project(id)?.title || id || labels.noProject
    }

    function options(section) {
        if (section === "options") {
            controlPanel.show(room.field.modelButton, "model", room.field)
        } else {
            editor.show(section)
        }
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
        function onEditorDraft(source) {
            const dir = area.selected?.workdir
            const same = dir?.kind === "project" && dir.projectId === source.project
                && (dir.repoKey || area.catalog.primaryRepo(dir.projectId)) === source.repo
                && (dir.worktreePath || "") === source.worktree && !area.selected.taskId
            if (same && area.ready && !area.selected.archived) {
                draftStore.appendBlock(area.chatId, source.draft)
                area.showThread()
                return
            }
            editor.show("new", source)
        }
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
            treePicker.reset()
            area.backToList()
            chats.summary = {}
            chats.turnReady = false
            chats.inTurnReady = false
            chats.compactWindow = 0
            browser.clearScope()
        }
    }

    ChatOptions {
        id: editor
        desk: area
        projectFilter: browser.project
    }
    ChatWorktrees {
        id: treePicker
        desk: area
    }
    ChatControls {
        id: controlPanel
        desk: area
    }

    RowLayout {
        id: agentBar
        visible: area.inEditor
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.margins: Skin.space.md
        height: visible ? Skin.sizes.shortRow : 0
        spacing: Skin.space.xs
        Glyph {
            name: "spark"
            ink: Skin.colors.accent
        }
        Caption {
            Layout.fillWidth: true
            text: area.labels.editorAgent
            font.weight: Skin.text.strong
        }
        DeskButton {
            symbol: "plus"
            flatStyle: true
            description: area.editorScope ? area.labels.newChat : area.labels.treeChatProjectMain
            enabled: !!area.editorScope && !area.writing
            onClicked: area.events.compose(area.editorScope)
        }
        DeskButton {
            symbol: "close"
            flatStyle: true
            objectName: "editor-hideAgent"
            description: area.labels.close
            onClicked: area.hideAgent()
        }
    }
    RowLayout {
        anchors.top: agentBar.bottom
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.bottom: parent.bottom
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
