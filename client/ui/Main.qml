pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import GrigDesk.Notifications
import "state" as State
import "components"
import "services"
import "theme"
import "shell"
import "modules/settings"
import "modules/chats"
import "modules/board"
import "modules/sandboxes"
import "modules/pipeline"
import "modules/routes"
import "modules/db"
import "modules/browser"
import "modules/ssh"
import "modules/docker"
import "modules/projects"
import "modules/video"
import "modules/showcase"
import "modules/sound"

ApplicationWindow {
    id: app
    required property var catalogs
    required property string initialLanguage
    required property bool forceLanguage
    required property int port
    property var exitReader: null
    property bool exitApproved: false
    property url draftLocation
    property State.Computers machines: null
    property var returnToPairing: null
    property string androidReleases: ""
    property var androidLicenses: []
    required property var microphone
    required property var readers
    required property var sections
    property bool multimedia: false

    readonly property bool connected: !machines || (machines.online && !machines.switching)
    readonly property bool canRefresh: connected && visible && visibility !== Window.Minimized
    readonly property bool localMode: port !== 0
    readonly property alias projectSession: projects
    readonly property alias newTree: worktreeDialog
    readonly property alias boardWriter: taskWriter
    readonly property alias boardTimers: taskTimers
    readonly property alias taskRuns: runs
    readonly property alias sandboxes: stands
    readonly property alias dockerWriter: containerWriter
    readonly property alias channelWriter: channelWriter
    readonly property alias pipelineWriter: runWriter
    readonly property alias routes: routesSession
    readonly property Profile profile: DeviceProfile
    readonly property Markdown markdown: Markdown {}
    readonly property alias catalog: directory
    readonly property alias modelHistory: chatArea.modelHistory
    readonly property alias usageFeed: limits
    readonly property alias agentInstaller: installer
    readonly property alias database: database
    readonly property alias ssh: remoteShell
    readonly property alias video: meetingState
    readonly property var prefs: profile.prefs
    readonly property var widths: profile.widths
    readonly property alias browserSession: browserState
    readonly property alias showcase: films
    readonly property alias sound: audioStudio
    readonly property alias selected: chatArea.selected
    readonly property alias ready: chatArea.ready
    readonly property alias chatId: chatArea.chatId
    readonly property alias operations: jobs
    readonly property var editor: sectionHost.editor
    readonly property bool editing: navigator.section === "editor"
    readonly property bool editorChat: editing && !!editor?.chatVisible && !sideDock && !navigator.cover
    readonly property bool chatFocused: editorChat && chatArea.activeFocus
    readonly property bool chatOverEditor: editorChat && logicalWidth < Skin.limits.dock
    readonly property int agentWidth: agentPaneWidth(widths.agent || Skin.sizes.agentWidth)
    readonly property bool switchingBlocked: !!exitDialog.phase || jobs.busy || browserState.writing
        || !!editor?.dirty || projects.dirty
    readonly property bool dictating: chatArea.voice.recording

    readonly property string language: prefs.language
    readonly property var labels: catalogs[language]
    readonly property alias guideOpen: guide.visible
    readonly property alias settingsOpen: preferences.visible
    readonly property bool dialogOpen: guideOpen || !!exitDialog.phase
        || projectPrompt.visible || preferences.visible
        || worktreeDialog.visible || installDialog.visible
        || chatArea.editorDialog.visible || filmSetup.visible || audioSheet.visible || sectionMenu.visible
        || mainBar.usagePanel.visible || mainBar.resourcePopup.visible || alerts.panel.visible
        || !!sectionHost.dialog || !!dockHost.dialog || !!editor?.dialogOpen
        || !!mainBar.machineMenu?.visible
    readonly property var appearance: preferences.visible ? preferences.draft : prefs
    readonly property real maximumZoom: Math.max(1, Math.min(
        contentItem.width / Skin.limits.minimum, contentItem.height / Skin.limits.minimumHeight))
    readonly property real zoom: Math.min(appearance.scale / 100, maximumZoom)
    readonly property bool windowBarVisible: mainChrome.integrated || !navigator.phone
        || ((!chatArea.hasThread || swiped) && navigator.inChat)
    readonly property int logicalWidth: Math.floor(contentItem.width / zoom)
    readonly property bool showRails: !navigator.phone && !focusMode
    readonly property bool showDock: !!navigator.tool && !navigator.detached && !focusMode
    readonly property bool bottomDock: showDock && navigator.bottomTool && !navigator.cover
    readonly property bool sideDock: showDock && !navigator.bottomTool && !navigator.cover
    readonly property int terminalLimit: workspace.height - Skin.limits.minimumHeight - Skin.sizes.border
    readonly property int terminalHeight: Math.max(Skin.sizes.terminalMin,
        Math.min(terminalLimit, widths.terminalHeight || Math.round(workspace.height / 3)))
    readonly property int innerWidth: logicalWidth - (showRails ? leftRail.implicitWidth * 2 : 0)
    readonly property int dockWidth: Math.min(Math.max(280, innerWidth - 540),
        Math.max(280, widths["tool:" + navigator.tool] || (navigator.tool === "browser" ? 524 : 304)))
    readonly property int workspaceWidth: innerWidth - (sideDock ? dockWidth + 1 : 0)
    readonly property bool compact: workspaceWidth < Skin.limits.split
    readonly property bool rail: workspaceWidth > (sideDock ? Skin.limits.dockProjects : Skin.limits.projects)
        && appearance.rail && !collapsed && !focusMode
    readonly property int railWidth: rail ? 50 : 0
    readonly property int listWidth: Math.min(workspaceWidth - railWidth - 404,
        Math.max(268, widths.list || (sideDock ? 290 : 320)))
    readonly property bool canFocus: !!chatId && navigator.inChat && !navigator.phone && !swiped
    property bool focusMode: false
    property bool swiped: false
    readonly property bool inWorkspace: !!navigator.tool || navigator.section !== "chats"
    property bool collapsed: false
    property string failure: ""

    width: 1360
    height: 860
    minimumWidth: Skin.limits.minimum
    minimumHeight: Skin.limits.minimumHeight
    title: Qt.application.displayName
    color: Skin.colors.base
    font.pixelSize: Skin.text.body
    font.family: Skin.text.family
    font.weight: Skin.text.regular
    visible: Skin.touch

    State.ProviderUsage {
        id: limits
        active: false
        reader: app.readers.usage
        watcher: app.localMode ? app.readers.usageWatch : null
        resetReader: app.readers.resetForecast
        hasCodex: directory.providers.some(provider => provider.id.toLowerCase() === "codex")
        showing: mainBar.usagePanel.visible || preferences.visible
    }

    State.Catalog {
        id: directory
        reader: app.readers.registry
        watcher: app.localMode ? app.readers.catalogWatch : null
        workspaceReader: app.readers.workspace
        onProvidersInvalidated: accessChanged => {
            preferences.session.syncProviders()
            if (accessChanged) {
                limits.invalidateAccount(accessChanged)
            }
        }
    }
    State.WorkspaceContext {
        id: contextInfo
        catalog: directory
        project: chatArea.selected?.workdir?.projectId || ""
        writing: chatArea.writing || chatArea.startingChat
        canStartChat: chatArea.canStartChat
        newChatStatus: chatArea.startingChat ? chatArea.newChatLabel : ""
        excerpts: page => chatArea.excerpts(page)
    }
    BrowserSession {
        id: browserState
        reader: app.readers.browser
        port: app.port
        chatId: app.chatId
        watching: navigator.tool === "browser" && !app.focusMode && (navigator.detached
            ? separate.visible && separate.visibility !== Window.Minimized
            : app.visible && app.visibility !== Window.Minimized)
        running: chatArea.session.running && app.visible && app.visibility !== Window.Minimized
    }
    State.Operations {
        id: jobs
    }
    AgentInstaller {
        id: installer
        reader: app.readers.providerInstall
        labels: app.labels
        available: app.localMode && app.connected
        dialogOpen: installDialog.visible
        onPresent: installDialog.showPlan()
        onReadErrorChanged: {
            if (readError && tracking && !dialogOpen) {
                app.failure = name + " · " + (labels[readError] || labels.invalid)
            }
        }
        onProblemChanged: {
            if (problem && !dialogOpen) {
                app.failure = name + " · " + (labels[problem] || labels.invalid)
            }
        }
        onFinished: ownJob => {
            app.settingsUpdated("installation")
            preferences.session.installationFinished()
            if (!dialogOpen && ownJob && result()?.status !== "succeeded") {
                app.failure = name + " · " + statusText(result())
            }
        }
    }
    State.Operation {
        registry: jobs
        running: installer.working
        symbol: "loader"
        label: installer.dialogOpen ? "" : installer.name
        description: installer.name + " · " + (installer.active ? installer.statusText(installer.active)
            : app.labels.prefAgentStarting)
        onActivate: installDialog.showPlan()
    }
    SandboxSession {
        id: stands
        nav: navigator
        onProblem: reason => bus.problem(reason, false)
    }
    State.ChannelWriter {
        id: channelWriter
        available: app.localMode && app.connected
        registry: jobs
        reader: app.readers.channelWrite
        onFinished: (query, reply) => {
            const reason = reply.error || reply.notice
            if (reason && navigator.section !== query.module) {
                bus.problem(reason, false)
            }
        }
    }
    WorktreeDialog {
        id: worktreeDialog
        desk: app
        onChanged: (project, repo) => bus.treesChanged(project, repo)
    }
    ProjectSession {
        id: projects
        desk: app
        nav: navigator
        events: bus
        prompt: projectPrompt
    }
    ConfirmAction {
        id: projectPrompt
        labels: app.labels
        prefix: "project"
    }
    VideoSession {
        id: meetingState
        nav: navigator
        readers: app.readers
        registry: jobs
        available: navigator.plugins.some(p => p.system && p.group === "tools" && p.id === "video")
    }
    BoardWriter {
        id: taskWriter
        registry: jobs
        reader: app.readers.boardWrite
        onFinished: (query, reply) => {
            if (query.kind === "shelf" && !reply.error) {
                bus.shelfChanged()
            }
            if (reply.error && navigator.section !== "board") {
                bus.problem(taskWriter.reason(reply.error), false)
            }
        }
    }
    DockerWriter {
        id: containerWriter
        registry: jobs
        reader: app.readers.dockerWrite
        label: app.labels.docker
        description: app.labels.dockerWorking
        symbol: "docker"
        onActivate: {
            if (navigator.tool !== "docker" && navigator.allRight.some(item => item.id === "docker")) {
                navigator.choose({id: "docker", group: "dock"})
            }
        }
        onFinished: reply => {
            if (navigator.tool !== "docker" && containerWriter.problem) {
                bus.problem(containerWriter.problem, false)
            }
        }
    }
    State.TaskRuns {
        id: runs
        reader: app.readers.boardRuns
        watcher: app.readers.pipeWatch
        port: app.port
        pipeline: sectionHost.pipeline?.feed || null
        bySource: !!sectionHost.board?.feed.needsRuns
        active: pipeline ? app.connected : app.canRefresh
            && (app.windowBarVisible || bySource || sectionMenu.visible && sectionMenu.group === "sections")
    }
    BoardTimers {
        id: taskTimers
        reader: app.readers.boardTimers
        watcher: app.readers.boardWatch
        writer: taskWriter
        board: sectionHost.board
        port: app.port
        active: app.canRefresh
        onOpenRequested: address => {
            navigator.choose(navigator.allLeft.find(item => item.id === "board"))
            sectionHost.board?.showTimers(address)
        }
    }
    ShowcaseSession {
        id: films
        soundAvailable: audioStudio.available && !audioStudio.busy
        onNarrate: (movie, scene) => audioStudio.openScene(movie, scene)
        registry: jobs
        nav: navigator
        onConfigure: (task, existing, draft) => filmSetup.show(task, existing, draft)
    }
    SoundSession {
        id: audioStudio
        nav: navigator
        events: bus
        registry: jobs
        canDraft: chatArea.canStartChat
        canInsert: films.writable && !films.failed
        onInsert: (take, origin) => audioSheet.show(take, origin)
        onReturnToScene: {
            if (films.available) {
                films.reveal()
            } else {
                sceneTarget = null
            }
        }
        onShowChats: {
            app.swiped = false
            app.collapsed = false
            navigator.home()
        }
    }
    SceneAudioSheet {
        id: audioSheet
        studio: films
    }
    FilmSetup {
        id: filmSetup
        studio: films
    }
    Connections {
        target: bus

        function onConnectionChanged() {
            worktreeDialog.close()
            filmSetup.clear()
            audioSheet.close()
            audioStudio.clear()
            films.clear()
            routesSession.clear()
        }

        function onPresentTask(task) {
            films.start(task)
        }
    }
    RouteAgent {
        id: routeAgent
        registry: jobs
        desk: app
        requests: chatArea.requests
        imageViewer: chatArea.imageViewer
        onOpenChat: row => {
            navigator.home()
            chatArea.openChat(row)
        }
    }
    RouteSession {
        id: routesSession
        registry: jobs
        desk: app
        agent: routeAgent

        // В конвейере выбираем только подтверждённую попытку. Если сервер
        // пока начал фоновую подготовку, показываем отфильтрованную очередь.
        onNavigate: (section, target) => {
            const item = navigator.allLeft.find(row => row.id === section)
            if (!item) {
                return
            }
            if (section === "pipeline") {
                const state = sectionHost.memories.get(section) || {}
                sectionHost.memories.set(section, Object.assign({}, state, {
                    project: target.profile,
                    choice: target.attempt ? JSON.stringify([target.id, target.profile, target.attempt]) : "",
                    search: target.fromStand ? "#" + target.id : target.attempt ? "" : target.id,
                    fromStand: !!target.fromStand,
                    group: "all",
                    anchor: null,
                    opened: !!target.attempt
                }))
            }
            navigator.choose(item)
            if (section === "board" && target) {
                if (target.standNumber) {
                    sectionHost.board?.findStand(target.standNumber)
                } else {
                    sectionHost.board?.showTimers(target)
                }
            }
        }
        onReceived: (query, reply) => {
            if (navigator.section !== "routes" && reply.error) {
                bus.problem(reply.error, false)
            }
        }
    }
    PipelineWriter {
        id: runWriter
        registry: jobs
        reader: app.readers.pipeWrite
        onFinished: (query, reply) => {
            app.updateWidget()
            runs.refresh()
            if (navigator.section !== "pipeline" && (reply.error || reply.notice === "pipeSavedPaused")) {
                bus.problem(runWriter.reason(reply.error || reply.notice), false)
            }
        }
    }
    DbRuntime {
        id: database
        writer: app.readers.dbWrite
        watcher: app.readers.dbWatch
        monitor: app.readers.dbQuery
        registry: jobs
        nav: navigator
    }
    SshState {
        id: remoteShell
        readers: app.readers
        operations: jobs
        localMode: app.localMode
        available: navigator.plugins.some(p => p.system && p.group === "dock" && p.id === "ssh")
        visible: navigator.tool === "ssh" && !app.focusMode
        chatId: navigator.section === "chats" ? app.chatId : ""
        chatTitle: chatId ? chatArea.catalog.chatLabel(app.selected, app.labels.newChat) : ""
        canQuote: !!chatId && chatArea.session.editable && !chatArea.voice.busy
        undoable: canQuote && chatArea.drafts.canUndoQuote(chatId)
    }
    State.AppEvents {
        id: bus
        soundEnabled: audioStudio.available && !audioStudio.busy
        onAudioToStudio: (chatId, file, title) => audioStudio.fromChat(chatId, file, title)
        onConnectionChanged: {
            runWriter.runnerRetries = []
            database.clear()
            containerWriter.result = null
            stands.clear()
            projects.clear()
        }
        onProblem: (reason, saved) => {
            const message = reason ? app.labels[reason] || app.labels.invalid : ""
            app.failure = (saved ? app.labels.saved + " " : "") + message
        }
        onSettings: section => app.settings(section)
        onOpenGuide: (article, fragment) => app.help(article, fragment)
        onOpenBoardTask: task => routesSession.navigate("board", task)
        onOpenInbox: target => {
            const entry = navigator.allLeft.concat(navigator.tools).find(item => item.id === "inbox")
            if (!entry) {
                bus.problem("tgInboxUnavailable", false)
                return
            }
            const memory = sectionHost.memories.get("inbox") || {}
            memory.target = target
            sectionHost.memories.set("inbox", memory)
            navigator.choose(entry)
        }
        onViewBrowser: {
            app.focusMode = false
            if (browserState.chatTab) {
                browserState.choose(browserState.chatTab.tabId)
            }
            navigator.tool = "browser"
        }
        onStageCommand: text => {
            if (!remoteShell.available || !text) {
                return
            }
            app.focusMode = false
            remoteShell.stage(text, "chat")
            navigator.tool = "ssh"
            if (navigator.detached) {
                separate.requestActivate()
            }
        }
        onQuoteSelection: (id, text) => {
            if (remoteShell.canQuote && remoteShell.chatId === id) {
                chatArea.drafts.quote(id, text)
            }
        }
        onUndoQuote: id => {
            if (remoteShell.undoable && remoteShell.chatId === id) {
                chatArea.drafts.undoQuote(id)
            }
        }
        onDismissQuote: id => {
            if (remoteShell.undoable && remoteShell.chatId === id) {
                chatArea.drafts.lastQuote = null
            }
        }
        onEditorChanges: source => {
            navigator.closeTool()
            navigator.choose(navigator.allLeft.find(item => item.id === "editor"))
            Qt.callLater(() => app.editor?.session.showTurn(source))
        }
        onEditorWorkspace: (project, repo, path, repos) => {
            navigator.closeTool()
            navigator.choose(navigator.allLeft.find(item => item.id === "editor"))
            app.editor?.session.openRepository(project, repo, path, false, repos)
        }
        onProjectEditor: (project, repo, root, changes) => {
            Qt.callLater(app.openProjectRepository, project, repo, root, changes)
        }
        onProjectChats: {
            navigator.home()
            app.collapsed = false
            app.swiped = false
        }
        onCompose: {
            if (navigator.detached) {
                app.requestActivate()
            }
        }
    }

    Binding {
        target: Skin
        property: "appearance"
        value: app.appearance
    }
    Binding {
        target: Skin
        property: "zoom"
        value: app.zoom
    }
    /**
     * Меню папки принадлежит выгружаемой странице. Сначала завершаем его
     * нажатие, затем из окна загружаем редактор и передаём ему адрес копии.
     */
    function openProjectRepository(project, repo, root, changes) {
        if (navigator.section !== "projects" || projects.selected !== project) {
            return
        }

        navigator.closeTool()
        navigator.choose(navigator.allLeft.find(item => item.id === "editor"))
        Qt.callLater(() => app.editor?.session.openRepository(project, repo, root, changes))
    }

    Binding {
        target: Commands
        property: "bindings"
        value: app.prefs
    }

    // Записи идут в разные ресурсы. Потребители обновляются при подтверждении
    // каждого ресурса, даже если следующий шаг всей серии завершится ошибкой.
    function settingsUpdated(resource, values = {}) {
        if (resource === "plugins") {
            navigator.refresh(false)
        }
        if (resource === "prefs" && values.chatAutoCompactWindow !== undefined) {
            chatArea.setCompactWindow(values.chatAutoCompactWindow)
        }
        if (["prefs", "providers", "access", "installation"].includes(resource)) {
            directory.refreshModels()
        }
    }

    /**
     * Стартовая проверка квот активная: сервер измеряет устаревшие лимиты
     * только при включённом автообновлении, иначе отдаёт сохранённую карту.
     * Параллельно читаем готовый кэш и принимаем события, чтобы открытие
     * панели не зависело от времени ответа исполнителей.
     */
    function checkUsage() {
        limits.active = true
        if (localMode) {
            readers.usageCheck.fetch({module: "usage", kind: "check"})
        }
    }

    // Переход между машинами закрывает текущую форму. Пока есть правки
    // или выполняется запрос, окно выбора не должно её подменять.
    function chooseComputer() {
        if (mainBar.machineMenu && !preferences.session.dirty && !preferences.busy) {
            preferences.close()
            mainBar.machineMenu.open()
        }
    }

    // Даже при явно включённых уведомлениях не передаём ОС запросы, ответы,
    // заголовки диалогов и данные соединений. Важен только вид события.
    function notifyEvent(allowed, event) {
        if (allowed && prefs.notifications && Application.state !== Qt.ApplicationActive
                && !profile.quietAt(prefs, new Date().getHours())) {
            readers.settingsAction.notify(event, language, prefs.notifySound)
        }
    }

    Connections {
        target: chatArea.requests.queue
        function onArrived() {
            app.notifyEvent(app.prefs.notifyRequest, NotificationEvent.ChatRequest)
        }
    }

    Connections {
        target: database
        property var pending: []
        function onWaitingChanged() {
            const ids = database.waiting.map(request => request.pid)
            if (ids.some(id => !pending.includes(id))) {
                app.notifyEvent(app.prefs.notifyDecision, NotificationEvent.Decision)
            }
            pending = ids
        }
    }

    // Подсказка открывается поверх рабочего раздела или редактируемых настроек.
    // Ссылка из ответа агента задаёт только адрес внутри текущего руководства.
    function help(id = "", fragment = "") {
        const topic = preferences.visible ? "settings" : navigator.tool || navigator.section
        const contexts = {
            board: "tasks", pipeline: "pipelines", editor: "qt-editor", shelf: "tasks",
            db: "plugins", ssh: "plugins", terminal: "plugins", telegram: "incoming",
            inbox: "incoming", github: "incoming", video: "speech", tools: "plugins"
        }
        if (!id && preferences.visible && preferences.editing && preferences.section === "storage") {
            fragment = labels.prefStorage.toLowerCase()
        }
        if (!id && !fragment && topic === "github") {
            fragment = "github-issues"
        }
        guide.show(id || contexts[topic] || topic, fragment)
    }

    // Запрос от виджета не заменяет модальное окно и ждёт окончания входа.
    // Для перехода используем тот же пункт, что и в основном меню клиента.
    function openWidgetSection() {
        if (Qt.platform.os !== "android" || !machines || !active || !connected
                || dialogOpen || navigator.loading || navigator.error) {
            return
        }
        const target = navigator.allLeft.find(item => item.id === "pipeline")
        if (target && readers.navigation.takePipelineRequest()) {
            navigator.choose(target)
        }
    }

    function updateWidget() {
        if (Qt.platform.os === "android" && machines && connected) {
            readers.navigation.syncWidget(language, false)
        }
    }

    onActiveChanged: {
        if (active && machines) {
            Qt.callLater(openWidgetSection)
            Qt.callLater(updateWidget)
        }
    }
    onDialogOpenChanged: {
        if (!dialogOpen && machines) {
            Qt.callLater(openWidgetSection)
        }
    }
    onLanguageChanged: {
        if (machines) {
            Qt.callLater(updateWidget)
        }
    }
    onConnectedChanged: {
        if (!connected && guideOpen) {
            guide.close()
        }
    }

    function settings(section) {
        preferences.show(section || 'appearance')
    }

    function showAgentAccess(id) {
        preferences.show("agents")
        preferences.go("agents", 1, "", id)
    }

    function agentPaneWidth(value) {
        return Math.max(Skin.limits.minimum, Math.min(innerWidth - Skin.sizes.editorWithChat, value))
    }

    function backToList() {
        swiped = false
        chatArea.backToList()
    }

    /**
     * Смена сервера отзывает все результаты предыдущего порта. Даже при совпадении
     * идентификаторов пользователь не увидит чужой черновик или прошлые модели.
     */
    function connectTo(number) {
        if (number === port) {
            return
        }
        guide.close()

        installDialog.close()
        installer.reset()
        preferences.close()
        swiped = false
        failure = ""
        limits.active = false
        for (const reader of Object.values(readers)) {
            reader.usePort(number)
        }
        meetingState.reset()
        port = number
        navigator.refresh(true)
        bus.connectionChanged()
        directory.refresh(true)
        checkUsage()
    }

    Connections {
        target: app.machines
        // Обновляем только данные, чтение которых прервалось. Исправные
        // списки сохраняют прокрутку, а редактор остаётся на месте.
        function onRestored() {
            if (navigator.error) {
                navigator.refresh(false)
            }
            if (directory.error) {
                directory.refreshModels()
            }
            if (directory.workspaceError) {
                directory.refreshWorkspace()
            }
            chatArea.recover()
            checkUsage()
        }
    }

    // На компьютере сначала применяем сохранённое оформление. Тогда первое
    // появление окна не сопровождается сменой рамки и потерей фокуса.
    Component.onCompleted: {
        // Только --demo запускается напрямую без уже загруженного профиля.
        if (!machines && !returnToPairing) {
            profile.restore(initialLanguage, forceLanguage)
        }
        visible = true
        navigator.restore = app.prefs.restoreSection ? profile.lastSection : ""
        navigator.refresh(true)
        directory.refresh()
        checkUsage()
    }

    /**
     * Назад закрывает сначала передний слой. Выбранный чат и его лента
     * сохраняются при переходах в разделы или раскрытии инструмента.
     */
    function goBack() {
        if (chatArea.imageViewer.visible) {
            chatArea.imageViewer.close()
        } else if (chatArea.selecting) {
            chatArea.selection.clear()
        } else if (focusMode) {
            focusMode = false
        } else if (navigator.tool) {
            if (!dockHost.goBack()) {
                navigator.closeTool()
            }
        } else if (editing && editor && editor.back()) {
            return
        } else if (navigator.section !== "chats") {
            if (!sectionHost.goBack()) {
                navigator.section = "chats"
            }
        } else {
            backToList()
        }
    }

    onCompactChanged: {
        if (!compact) {
            swiped = false
        }
    }
    onCanFocusChanged: {
        if (!canFocus) {
            focusMode = false
        }
    }
    readonly property bool canGoBack: chatArea.imageViewer.visible || focusMode || inWorkspace
        || chatArea.selecting || (compact && chatArea.hasThread && !swiped)
    ExitDialog {
        id: exitDialog
        objectName: "exitDialog"
        reader: app.exitReader
        labels: app.labels
        onAccepted: {
            app.exitApproved = true
            app.close()
        }
    }

    onClosing: function(event) {
        chatArea.drafts.flush()
        if (exitApproved) {
            return
        }
        if (exitDialog.phase) {
            event.accepted = false
            return
        }
        if (guideOpen && Qt.platform.os === "android") {
            event.accepted = false
            guide.back()
        } else if (installDialog.visible) {
            event.accepted = false
            installDialog.close()
        } else if (worktreeDialog.writing) {
            event.accepted = false
        } else if (preferences.visible && Qt.platform.os === "android") {
            event.accepted = false
            preferences.back()
        } else if (preferences.visible && !preferences.allowClose()) {
            event.accepted = false
        } else if (Qt.platform.os === "android" && (canGoBack || dialogOpen)) {
            event.accepted = false
            if (dialogOpen) {
                const front = [
                    worktreeDialog, projectPrompt, preferences, chatArea.editorDialog, filmSetup,
                    audioSheet, sectionMenu,
                    mainBar.usagePanel, mainBar.resourcePopup, alerts.panel, dockHost.dialog,
                    sectionHost.dialog, mainBar.machineMenu
                ].find(p => p?.visible)
                if (front && front === mainBar.machineMenu && !front.canClose) {
                    return
                }
                if (front) {
                    front.close()
                } else {
                    editor?.dismiss()
                }
            } else {
                goBack()
            }
        } else if (!projects.allowClose() || (editor && !editor.allowClose())) {
            event.accepted = false
        } else if (returnToPairing) {
            event.accepted = false
            returnToPairing()
        } else if (exitReader && Qt.platform.os !== "android"
                && (!machines || machines.ownsServer || machines.switching)) {
            event.accepted = false
            exitDialog.begin()
        }
    }
    Shortcut {
        sequence: Commands.help
        enabled: app.connected && !app.dialogOpen
        onActivated: app.help()
    }
    Shortcut {
        sequences: Commands.back
        enabled: app.canGoBack && !app.dialogOpen
        onActivated: app.goBack()
    }
    Shortcut {
        sequence: Commands.cancelKey
        enabled: (chatArea.imageViewer.visible || chatArea.selecting || app.focusMode || app.inWorkspace)
            && !app.dialogOpen && !errorBar.visible
        onActivated: app.goBack()
    }
    Shortcut {
        sequence: Commands.focusMode
        enabled: app.canFocus && !app.dialogOpen
        onActivated: app.focusMode = !app.focusMode
    }
    Instantiator {
        model: navigator.allRight.concat(navigator.allLeft.filter(entry => entry.id === "editor"))
        delegate: Shortcut {
            required property var modelData
            sequence: modelData.shortcut
            enabled: !!modelData.shortcut && !app.dialogOpen
            onActivated: navigator.choose(modelData)
        }
    }
    Shortcut {
        sequence: Commands.settings
        enabled: !app.dialogOpen
        onActivated: app.settings()
    }
    Shortcut {
        sequence: Commands.newChat
        enabled: !app.dialogOpen && chatArea.canOpenChat
        onActivated: bus.compose(null)
    }
    Navigation {
        id: navigator
        terminalFits: app.terminalLimit >= Skin.sizes.terminalMin
        desk: app
        unread: chatArea.unread
        sections: app.sections
        onLoadingChanged: {
            if (!loading) {
                Qt.callLater(app.openWidgetSection)
            }
        }
        onSectionChanged: {
            if (app.prefs.restoreSection) {
                app.profile.lastSection = section
            }
        }
    }

    SectionMenu {
        id: sectionMenu
        nav: navigator
        railWidth: leftRail.implicitWidth
    }

    Connections {
        target: navigator
        function onPhoneChanged() {
            if (sectionMenu.visible) {
                sectionMenu.close()
            }
        }
    }

    WindowChrome {
        id: mainChrome
        frame: app
        labels: app.labels
        systemFrame: app.appearance.systemFrame
        barHeight: mainBar.height
    }

    ColumnLayout {
        width: app.logicalWidth
        height: parent.height / app.zoom
        scale: app.zoom
        transformOrigin: Item.TopLeft
        spacing: 0

        WindowBar {
            id: mainBar
            objectName: "mainBar"
            navigationWidth: leftRail.implicitWidth
            frameInset: mainChrome.inset
            Layout.fillWidth: true
            visible: app.windowBarVisible
            nav: navigator
            operations: jobs
            pipelineGroup: sectionHost.pipeline?.view.group || ""
            notificationCount: chatArea.requests.queue.items.length
            notificationsOpen: alerts.panel.visible
            onShowNotifications: alerts.show()
            onShowPipeline: group => {
                navigator.choose(navigator.allLeft.find(item => item.id === "pipeline"))
                sectionHost.pipeline?.showGroup(group)
            }
        }
        Separator {
            visible: app.windowBarVisible
            Layout.fillWidth: true
        }
        RowLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            spacing: 0

            SideRail {
                id: leftRail
                objectName: "leftRail"
                visible: app.showRails
                Layout.fillHeight: true
                rightSide: false
                label: app.labels.sections
                nav: navigator
                selected: sectionMenu.visible || navigator.current?.group === "tools"
                    ? "tools" : navigator.section
                onPick: function(entry, trigger) {
                    if (entry.id === "tools") {
                        sectionMenu.show("tools", trigger)
                    } else {
                        navigator.choose(entry)
                    }
                }
            }
            ColumnLayout {
                id: workspace
                Layout.fillWidth: true
                Layout.fillHeight: true
                spacing: 0

                RowLayout {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    spacing: 0

                    SectionHost {
                        id: sectionHost
                        objectName: "sectionPanel"
                        visible: navigator.section !== "chats" && !navigator.cover && !app.chatOverEditor
                        Layout.fillWidth: true
                        Layout.fillHeight: true
                        nav: navigator
                        events: bus
                        context: contextInfo
                        dock: false
                    }
                    Divider {
                        visible: app.editorChat && !app.chatOverEditor
                        Layout.fillHeight: true
                        rightSide: true
                        label: app.labels.dockResize
                        startWidth: app.agentWidth
                        onResizeTo: value => app.profile.resizePane("agent", app.agentPaneWidth(value), false)
                        onFinished: app.profile.resizePane("agent", app.agentWidth, true)
                        onRestore: app.profile.resizePane("agent", 0, true)
                    }
                    ChatPage {
                        id: chatArea
                        multimedia: app.multimedia
                        onAnswered: app.notifyEvent(app.prefs.notifyAnswer, NotificationEvent.Answer)
                        sshAvailable: remoteShell.available
                        visible: navigator.inChat || app.editorChat
                        Layout.fillWidth: !app.editorChat || app.chatOverEditor
                        Layout.preferredWidth: app.editorChat && !app.chatOverEditor ? app.agentWidth : -1
                        Layout.fillHeight: true
                        inEditor: app.editorChat
                        editorScope: app.editor?.session.scope || null
                        treeDetails: app.editor?.session.treeDetails.length
                            ? app.editor.session.treeDetails : app.editor?.session.trees || []
                        newTree: worktreeDialog
                        readers: app.readers
                        markdown: app.markdown
                        browserSession: browserState
                        port: app.port
                        drafts.remoteKey: app.machines?.computer(app.port)?.storageKey || ""
                        drafts.removeStoredText: name => app.readers.history.removeDraftText(name)
                        draftLocation: app.draftLocation
                        connected: app.connected
                        catalog: directory
                        events: bus
                        operations: jobs
                        microphone: app.microphone
                        profile: app.profile
                        appearance: app.appearance
                        labels: app.labels
                        foreground: app.active && visible
                        dialogOpen: app.dialogOpen
                        focusMode: app.focusMode
                        collapsed: app.collapsed
                        swiped: app.swiped
                        workspaceWidth: app.editorChat && !app.chatOverEditor
                            ? app.agentWidth : app.workspaceWidth
                        listWidth: app.listWidth
                        rail: !app.editorChat && app.rail
                        railWidth: app.editorChat ? 0 : app.railWidth
                        onHideAgent: app.editor.chatVisible = false
                        onShowThread: {
                            app.swiped = false
                            if (!app.editorChat) {
                                navigator.section = "chats"
                            }
                            if (navigator.cover) {
                                navigator.closeTool()
                            }
                        }
                    }
                    Divider {
                        objectName: "dockDivider"
                        readonly property string key: "tool:" + navigator.tool
                        visible: app.sideDock
                        Layout.fillHeight: true
                        label: app.labels.dockResize
                        rightSide: true
                        startWidth: app.dockWidth
                        onResizeTo: value => app.profile.resizePane(key,
                            Math.min(app.innerWidth - 540, Math.max(280, value)), false)
                        onFinished: app.profile.resizePane(key, app.dockWidth, true)
                        onRestore: app.profile.resizePane(key, 0, true)
                    }
                    Item {
                        id: dockSlot
                        visible: app.showDock && !app.bottomDock
                        Layout.preferredWidth: app.dockWidth
                        Layout.fillWidth: navigator.cover
                        Layout.fillHeight: true
                    }
                }
                Divider {
                    objectName: "terminalDivider"
                    visible: app.bottomDock
                    Layout.fillWidth: true
                    horizontal: true
                    rightSide: true
                    label: app.labels.terminalResize
                    startHeight: app.terminalHeight
                    onResizeTo: value => app.profile.resizePane("terminalHeight",
                        Math.min(app.terminalLimit, Math.max(Skin.sizes.terminalMin, value)), false)
                    onFinished: app.profile.resizePane("terminalHeight", app.terminalHeight, true)
                    onRestore: app.profile.resizePane("terminalHeight", 0, true)
                }
                Item {
                    id: bottomSlot
                    visible: app.bottomDock
                    Layout.fillWidth: true
                    Layout.preferredHeight: app.terminalHeight
                }
            }
            SideRail {
                objectName: "rightRail"
                visible: app.showRails
                Layout.fillHeight: true
                rightSide: true
                nav: navigator
                selected: navigator.tool
                label: app.labels.dock
                onPick: entry => navigator.choose(entry)
            }
        }
        PhoneNavigation {
            objectName: "phoneNavigation"
            visible: navigator.phone && !InputMethod.visible
            Layout.fillWidth: true
            nav: navigator
            menu: sectionMenu
        }
    }

    Window {
        id: separate
        readonly property bool databaseTool: navigator.tool === "db"

        objectName: "toolWindow"
        title: (navigator.activeTool?.title || "") + " · " + Qt.application.displayName
        visible: navigator.detached && app.visible && !app.focusMode
        width: databaseTool ? Math.min(Skin.sizes.dbWindowWidth * app.zoom,
            Math.min(Screen.width, Screen.desktopAvailableWidth) - Skin.space.gutter) : 420
        height: databaseTool ? Math.min(Skin.sizes.dbWindowHeight * app.zoom,
            Math.min(Screen.height, Screen.desktopAvailableHeight) - Skin.space.gutter) : 660
        minimumWidth: Skin.limits.minimum
        minimumHeight: 320
        color: Skin.colors.side
        // Панель возвращается в рабочую область до закрытия отдельного окна.
        // Отказ в закрытии скрытого окна помешал бы Qt завершить всё приложение.
        onClosing: navigator.detached = false
        WindowChrome {
            id: toolChrome
            frame: separate
            labels: app.labels
            systemFrame: app.appearance.systemFrame
            barHeight: Skin.sizes.heading
            closeLabel: app.labels.attachDock
        }
        Item {
            id: outside
            scale: app.zoom
            transformOrigin: Item.TopLeft
            width: parent.width / scale
            height: parent.height / scale
        }
    }
    SectionHost {
        id: dockHost
        objectName: "toolPanel"
        frameInset: navigator.detached ? toolChrome.inset : 0
        parent: navigator.detached ? outside : app.bottomDock ? bottomSlot : dockSlot
        anchors.fill: parent
        nav: navigator
        events: bus
        context: contextInfo
        dock: true
    }

    DragHandler {
        target: null
        enabled: navigator.phone && navigator.inChat && chatArea.hasThread && !app.dialogOpen
            && !InputMethod.visible && !chatArea.imageViewer.visible
        acceptedDevices: PointerDevice.TouchScreen | PointerDevice.TouchPad
        xAxis.enabled: true
        yAxis.enabled: false
        dragThreshold: 24
        onActiveChanged: {
            if (active || !enabled) {
                return
            }
            const dx = centroid.scenePosition.x - centroid.scenePressPosition.x
            const dy = centroid.scenePosition.y - centroid.scenePressPosition.y
            const limit = Math.max(64, app.width * 0.19)
            if (Math.abs(dy) < Math.abs(dx) * 0.55
                    && centroid.scenePressPosition.y < app.height - 185 * app.zoom) {
                if (dx > limit) {
                    app.swiped = true
                } else if (dx < -limit) {
                    app.swiped = false
                }
            }
        }
    }

    GuideDialog {
        id: guide
        desk: app
    }

    ChatNotifications {
        id: alerts
        width: app.logicalWidth
        height: parent.height / app.zoom
        scale: app.zoom
        transformOrigin: Item.TopLeft
        barHeight: app.windowBarVisible ? mainBar.height : 0
        showToasts: !app.dialogOpen && !errorBar.visible
        requests: chatArea.requests
        labels: app.labels
        catalog: directory
        onOpenChat: (row, requestKey) => {
            navigator.home()
            chatArea.openChat(row, requestKey)
        }
    }

    Preferences {
        id: preferences
        nav: navigator
        desk: app
    }
    AgentInstallDialog {
        id: installDialog
        flow: installer
    }
    Popup {
        id: errorBar
        parent: Overlay.overlay
        visible: !!app.failure
        width: Math.min(parent.width - 24, 560)
        x: (parent.width - width) / 2
        y: 58
        z: 50
        onClosed: app.failure = ""
        padding: 0
        background: Item {}
        contentItem: Notice {
            message: app.failure
            closeLabel: app.labels.close
            onDismiss: app.failure = ""
        }
    }
}
