pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import QtCore
import "../../components"
import "../../state"
import "../../services"
import "../../theme"

FocusScope {
    id: area
    required property var readers
    required property Markdown markdown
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
    required property url draftLocation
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
    readonly property alias textMenu: room.textMenu
    readonly property alias imageViewer: room.imageViewer
    readonly property ChatStepImages stepImages: ChatStepImages {
        desk: area
        pages: transcript
    }
    readonly property var editorDialog: media.dialog.visible ? media.dialog
        : textMenu.visible ? textMenu
        : browser.menu.prompt.visible ? browser.menu.prompt
        : browser.menu.visible ? browser.menu
        : workspacePicker.visible ? workspacePicker
        : memory.prompt.visible ? memory.prompt
        : memory.visible ? memory
        : controlPanel
    readonly property alias contextDialog: memory
    readonly property alias workspace: workspacePicker
    readonly property alias controls: controlPanel
    readonly property alias modelHistory: favorites
    readonly property alias words: chatLabels
    readonly property alias preview: chatPreview
    readonly property alias runningIds: runningChats.ids
    readonly property alias requests: chatRequests
    readonly property alias selection: selection
    readonly property bool selecting: browser.visible && selection.count > 0 && !selection.busy
    readonly property int unread: chats.summary.unread || 0
    readonly property bool writing: chatSession.busy
    // На Android окно остаётся активным и в фоне, поэтому сверяем состояние приложения.
    readonly property bool inForeground: foreground
        && (Qt.platform.os !== "android" || Application.state === Qt.ApplicationActive)
    property date today: new Date()
    property bool firstLoad: true
    property var pendingChat: null

    readonly property alias start: starter
    readonly property bool hasThread: !!selected || starter.showing
    readonly property string draftId: starter.showing ? starter.localId : chatId
    readonly property bool startingChat: !!pendingChat || starter.creating
    readonly property bool canStartChat: connected && !startingChat
    readonly property bool canOpenChat: connected && !pendingChat
    readonly property string newChatLabel: !connected ? labels.offlineState
        : pendingChat ? labels.chatCreationQueued : labels.newChat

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
        storage: area.draftLocation.toString() ? draftStorage : null
    }
    Settings {
        id: draftStorage
        location: area.draftLocation
        category: "chatDrafts"
    }
    onInForegroundChanged: {
        if (!inForeground) {
            draftStore.flush()
        }
    }
    onConnectedChanged: {
        if (!connected) {
            pendingChat = null
            starter.connectionLost()
        }
    }

    // При приёме уточнения сессия на мгновение свободна до проверки доставки.
    // Запись можно начать лишь после того, как ответ обработан целиком.
    onWritingChanged: {
        if (!writing && pendingChat) {
            Qt.callLater(resumePending)
        }
    }

    // Проект последнего созданного чата хранится на устройстве отдельно для каждого
    // подключения: у разных машин идентификаторы проектов не совпадают.
    property Settings projectStore: Settings {
        id: projectStore
        category: "chatProjects"
        property string last: ""
    }
    ChatStart {
        id: starter
        desk: area
        list: chats
        history: transcript
        listVerified: updates.listVerified
        onOpened: {
            area.showThread()
            room.field.focusDraft()
        }
        onProblem: reason => area.events.problem(reason, false)
        onCreated: (row, foreground) => {
            updates.confirmCreation(row)
            room.field.moveDraft(localId, row.id)
            if (foreground) {
                browser.afterCreation(row)
                chatSession.open(row, false)
            } else {
                chats.refresh()
            }
        }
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
        chatId: area.draftId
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
        changingCards: selection.busy
        canSend: !area.localMode || chats.turnReady
        compactWindow: chats.compactWindow
        onSelectedChanged: {
            if (selected?.modelRef?.provider && selected?.modelRef?.model) {
                favorites.remember(area.catalog.key(selected.modelRef))
            }
            area.rememberProject(selected?.workdir?.projectId)
        }
        // Нажатие «+» уже убрало старую ошибку. Если предыдущая операция
        // завершилась с ошибкой позже, при создании чата оставляем её на экране.
        onStarted: {
            if (!area.pendingChat) {
                area.events.problem("", false)
            }
        }
        onAnswered: area.answered()
        onFailed: (reason, saved) => {
            workspacePicker.failed(reason, saved)
            area.events.problem(reason, saved)
        }
        onCommitted: kind => workspacePicker.committed(kind)
        onArchived: area.backToList()
        onRefreshList: chats.refresh()
        onRefreshActivity: presence.refresh()
    }

    Operation {
        registry: area.operations
        running: selection.busy || !!chatSession.action || chatSession.notes.length > 0 || dictation.busy
            || starter.creating || chatSession.runningChats.length > 0 || !!chatRequests.sending
    }
    ChatRequests {
        id: chatRequests
        reader: area.readers.chatRequests
        markdown: area.markdown
        port: area.port
        active: updates.active && !updates.starting
        onFailed: reason => area.events.problem(reason, false)
    }
    RunningChats {
        id: runningChats
        reader: area.readers.runningChats
        port: updates.starting ? 0 : updates.connection
        local: chatSession.runningChats
    }

    Pages {
        id: chats
        objectName: "chats"
        reader: area.readers.list
        today: area.today
        initialList: area.localMode && area.firstLoad
        onLoaded: function(continuation) {
            if (area.firstLoad && !area.localMode && !area.compact
                    && !starter.showing && count && !continuation) {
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

    ChatSelection {
        id: selection
        desk: area
        pages: chats
        writer: area.readers.writer.independent(selection)
        onRemoved: id => area.removeChat(id)
        onMarkingUnread: id => readMark.hold(id)
    }

    // Удаление подтверждается ответом или событием с другой машины.
    // Оба пути должны очищать только черновик исчезнувшего чата.
    function removeChat(id) {
        starter.forget(id)
        draftStore.put(id, "", [])
        if (area.chatId === id) {
            area.backToList()
        }
    }

    ChatUpdates {
        id: updates
        creating: starter.creating
        port: area.port
        active: area.connected && (Qt.platform.os !== "android" || Application.state === Qt.ApplicationActive)
        historyVisible: area.visible
        feed: area.readers.chatWatch
        list: chats
        history: transcript
        onActivityChangedForChat: presence.refresh()
        onActivityChanged: runningChats.refresh()
        onTurnScheduled: id => selection.markBusy(id)
        onRequestsInvalidated: chatRequests.refresh()
        onRemoved: id => area.removeChat(id)
    }
    ChatReadMark {
        id: readMark
        reader: area.readers.writer
        session: chatSession
        pages: transcript
        port: area.port
        connected: area.connected
        foreground: area.inForeground
        visible: room.visible
        atEnd: room.atEnd
        onRefreshList: chats.refresh()
    }
    ChatPresence {
        id: presence
        reader: area.readers.chatStatus
        port: area.visible && chats.inTurnReady ? updates.connection : 0
        chatId: area.chatId
        following: !!presence.live?.runId && !presence.live.queued
            && !chatSession.tracked(presence.live.turnId)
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
            for (let j = (message.progress?.count || 0) - 1; j >= 0; --j) {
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

    function projectTitle(id) {
        return catalog.project(id)?.title || id || labels.noProject
    }

    function openModelPicker() {
        controlPanel.show(room.field.modelButton, "model", room.field)
    }

    /**
     * Единый выбор проекта, папки и задачи открывается из конкретной кнопки
     * шапки или меню и получает фокус обратно к своему инициатору.
     */
    function openWorkspace(trigger, mode) {
        workspacePicker.show(trigger || null, mode || "smart")
    }

    /**
     * Ветка известна из открытого редактора или уже прочитанного каталога чата.
     * Без неё шапка показывает каталог копии либо ключ репозитория, а не выдумку.
     */
    function knownBranch(projectId, repoKey, path) {
        if (!projectId || !repoKey) {
            return ""
        }
        return workspacePicker.titleFor(projectId, repoKey, path || "")
    }

    /**
     * Запоминаем одно нажатие даже во время записи. Явный источник задаёт
     * проект, копию и черновик редактора. Выбор слева и последний проект
     * фиксируем сразу, пока пользователь не перешёл в другой разговор.
     */
    function newChat(source) {
        if (!canOpenChat) {
            return
        }
        if (starter.composing || starter.creating) {
            if (!source || starter.creating) {
                starter.reveal()
                return
            }
            starter.leave()
        }

        events.problem("", false)
        pendingChat = source || {project: browser.project || lastProject()}
        resumePending()
    }

    /**
     * Параметры старого разговора проверяются отдельным запросом и не мешают
     * открыть черновик. Для остальных записей ждём обработки квитанции.
     */
    function resumePending() {
        const savingOptions = ["options", "tuning"].includes(chatSession.action?.kind)
        if (!pendingChat || !connected || (writing && !savingOptions)) {
            return
        }
        const origin = pendingChat
        pendingChat = null
        starter.begin(origin, prefs.preferred || favorites.recent[0] || "")
    }

    /**
     * Последний проект действует, пока он есть в каталоге текущего подключения.
     * После удаления проекта или смене машины новый чат создаётся без проекта.
     */
    function lastProject() {
        const id = profile.decode(projectStore.last)[String(port)] || ""
        return catalog.project(id) ? id : ""
    }

    /**
     * Запоминаем проект открытого или созданного чата: разговор без проекта
     * не стирает прежний выбор. Шапка с папкой приходит с сервера после открытия.
     */
    function rememberProject(id) {
        const records = profile.decode(projectStore.last)
        if (!id || records[String(port)] === id) {
            return
        }
        records[String(port)] = id
        projectStore.last = JSON.stringify(records)
        projectStore.sync()
    }

    function openChat(row, requestKey = "") {
        starter.leave()
        showThread()
        chatSession.open(row, browser.archived)
        starter.resume(row.id)
        room.requestPanel.show(requestKey)
        InputMethod.hide()
    }

    function backToList() {
        starter.leave()
        workspacePicker.reset()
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
            area.newChat(source)
        }
        function onProjectChats(id) {
            if (area.compact) {
                area.backToList()
            }
            browser.clearScope(id)
        }

        function onCompose(source) {
            area.newChat(source)
        }

        /**
         * На новой машине ждём первый подтверждённый список заново.
         * Счётчики, выбор чата и сведения о протоколе принадлежат прежней машине.
         */
        function onConnectionChanged() {
            workspacePicker.reset()
            area.pendingChat = null
            starter.reset()
            area.backToList()
            area.firstLoad = true
            chats.summary = {}
            chats.turnReady = false
            chats.optionsReady = false
            chats.inTurnReady = false
            chats.compactWindow = 0
            browser.clearScope()
        }
    }

    ContextDialog {
        id: memory
        desk: area
    }
    Connections {
        target: area.catalog
        /**
         * Смена доступа может не изменить ревизию чата. Сразу убираем подсказки
         * старой сессии, затем перечитываем окно истории с актуальным каталогом.
         */
        function onProvidersInvalidated(accessChanged) {
            const chat = chatSession.selected
            if (!accessChanged || !chat || !area.connected) {
                return
            }
            if (chat.modelRef?.provider && chat.modelRef.provider !== accessChanged) {
                return
            }
            if (chat.commandCatalog) {
                chatSession.selected = Object.assign({}, chat, {commandCatalog: null})
            }
            transcript.refresh()
        }
    }
    WorkspacePicker {
        id: workspacePicker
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
            symbol: area.startingChat ? "clock" : "plus"
            flatStyle: true
            description: area.editorScope ? area.newChatLabel : area.labels.treeChatProjectMain
            enabled: !!area.editorScope && area.canStartChat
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
                && (area.compact ? !area.hasThread || area.swiped : !area.collapsed)
            desk: area
            pages: chats
            waitingForSync: updates.starting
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
            visible: !area.compact || (area.hasThread && !area.swiped)
            desk: area
            pages: transcript
        }
    }
}
