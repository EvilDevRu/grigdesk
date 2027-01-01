import QtQuick
import "../../state" as State

QtObject {
    id: state
    required property var host
    readonly property var desk: host.nav.desk
    readonly property var writer: desk.channelWriter
    readonly property var listReader: desk.readers.inboxDetail
    readonly property var labels: host.nav.labels
    readonly property var status: snapshot?.status
    readonly property var channel: snapshot?.channel
    readonly property bool connected: status?.connection === "connected"
    readonly property bool offline: desk.localMode && !writer.available
    readonly property bool inbox: host.nav.plugins.some(entry => entry.id === "inbox")
    readonly property bool intakeKnown: connected && channel?.connection === "connected"
    readonly property bool active: channel?.participation === "active"
    readonly property bool paused: channel?.participation === "deactivated"
    readonly property bool hasArchive: inbox && intakeKnown && !offline && (active || paused)
    readonly property bool busy: writer.running || loading
    readonly property bool ready: connected && writer.available && !busy && !failure
    readonly property bool editable: ready && !!snapshot?.fingerprint && !snapshot.rulesError
    readonly property bool dirty: project !== (snapshot?.project || "")
        || taskKind !== (snapshot?.taskKind || "bug")
    readonly property var projects: desk.catalog.projects.filter(row => !row.archivedAt)
    readonly property bool known: projects.some(row => row.id === project)
    readonly property bool ruleReady: !!snapshot?.project && !snapshot.rulesError && (!desk.localMode
        || projects.some(row => row.id === snapshot.project))
    readonly property bool receiving: hasArchive && active && ruleReady
    readonly property bool canSave: editable && dirty && known
    readonly property bool canSwitch: ready && inbox && intakeKnown && !channel.readOnly
        && !dirty && (active || (editable && ruleReady))

    property bool mounted: false
    property bool loading: true
    property bool refreshDue: false
    property var snapshot: null
    property string failure: ""
    property string project: ""
    property string taskKind: "bug"
    property string message: ""
    property bool listing: false
    property bool partial: false
    property string listFailure: ""
    property var recent: []
    property int reviewCount: 0

    signal confirm(string title, string hint, string action, var accept)
    signal dismiss()

    // У страницы источника и «Входящих» один ридер. При переходе
    // отменяем незавершённое чтение и освобождаем строки старого репозитория.
    function clearRecent() {
        listReader.reset()
        listing = false
        recent = []
        reviewCount = 0
        listFailure = ""
        partial = false
    }

    // Запрашиваем только список без выбранной карточки и текста переписки.
    // Тот же фильтр канала действует при переходе к отдельному обращению.
    function receiveList(reply) {
        listing = false
        listFailure = reply.error || ""
        partial = !!reply.partial || !!reply.truncated

        const issues = listFailure ? [] : (reply.rows || []).filter(row => row.channel === "github")

        reviewCount = issues.filter(row => row.remaining > 0).length
        recent = issues.sort((a, b) => b.lastAt - a.lastAt).slice(0, 5)
    }

    // Ответы подписки только запрашивают свежее чтение. Отложенная
    // сверка не прерывает запись и не повторяет её при восстановлении связи.
    function reload() {
        if (offline) {
            host.reader.reset()
            loading = false
            failure = "offline"
            clearRecent()
            return
        }
        if (!mounted || writer.running) {
            loading = false
            refreshDue = true
            return
        }
        refreshDue = false
        loading = true
        host.reader.fetch({
            module: "github",
            kind: "list"
        })
    }

    function reset() {
        project = snapshot?.project || ""
        taskKind = snapshot?.taskKind || "bug"
    }

    // Черновик привязан к репозиторию и версии правила. Новые Issues
    // не меняют форму, а смена источника снимает прежнее подтверждение.
    function receive(reply) {
        loading = false
        failure = reply.error || ""
        if (failure) {
            clearRecent()
            return
        }
        const sameSource = status?.repositoryId === reply.status.repositoryId
        const same = sameSource && snapshot?.fingerprint === reply.fingerprint
        const keep = dirty && same
        if (!same && dirty && message !== "githubProjectGone") {
            message = "githubChanged"
        }
        snapshot = reply
        if (!keep) {
            reset()
        }

        if (!sameSource || !hasArchive) {
            clearRecent()
        }
        if (hasArchive) {
            listing = true
            listReader.fetch({
                module: "inbox",
                kind: "list",
                preview: false
            })
        }
    }

    function openInbox(ref = "") {
        host.events.openInbox({
            channel: "github",
            ref
        })
    }

    // Подтверждение сохраняет версию из показанной формы. Даже если
    // придёт событие от другого окна, адрес команды не подменится.
    function submit(query) {
        if (!mounted || !ready || !writer.submit(query)) {
            return
        }
        message = ""
    }

    // Смена проекта требует подтверждения. Запрос сохраняет значения
    // и версию показанной формы на момент открытия диалога.
    function save() {
        if (!canSave) {
            return
        }
        const query = {
            module: "github",
            kind: "save",
            repositoryId: status.repositoryId,
            expectedPolicyFingerprint: snapshot.fingerprint,
            project,
            taskKind
        }
        if (snapshot.project && project !== snapshot.project) {
            confirm(labels.githubMove, labels.githubMoveHint, labels.tgSave, () => submit(query))
        } else {
            submit(query)
        }
    }

    // Пауза оставляет подключение и ранее созданные карточки. Включение
    // допускаем только для сохранённого правила с известным проектом.
    function switchIntake() {
        if (!canSwitch) {
            return
        }
        const query = {
            module: "github",
            kind: active ? "deactivate" : "activate",
            repositoryId: status.repositoryId,
            expectedPolicyFingerprint: snapshot.fingerprint || "",
            activationVersion: channel.activationVersion
        }
        const hint = active ? labels.githubPauseHint : labels.githubStartHint
        confirm(labels.tgIntake, hint.replace("{repo}", status.fullName),
            active ? labels.githubPause : labels.githubActivate, () => submit(query))
    }

    // Каталог плагинов обновляется независимо от списка. При отключении
    // очереди сразу убираем строки, при возврате сверяем версию активации.
    onInboxChanged: {
        if (!mounted) {
            return
        }
        if (!inbox) {
            dismiss()
            clearRecent()
        } else if (!loading) {
            reload()
        }
    }

    Component.onCompleted: {
        mounted = true
        reload()
    }
    property Connections leaving: Connections {
        target: state.host
        function onLeaving() {
            state.mounted = false
            state.clearRecent()
            state.dismiss()
        }
    }
    property Connections issues: Connections {
        target: state.listReader
        function onReceived(reply) {
            if (state.mounted && state.listing && state.hasArchive) {
                state.receiveList(reply)
            }
        }
    }
    property Connections responses: Connections {
        target: state.host.reader
        function onReceived(reply) {
            if (state.mounted && !state.offline) {
                state.receive(reply)
            }
        }
    }
    // В настройках можно подключить или отключить репозиторий. Сверяем
    // его при закрытии окна, даже если подписка на события недоступна.
    property Connections settings: Connections {
        target: state.desk
        function onSettingsOpenChanged() {
            if (state.mounted && !state.desk.settingsOpen) {
                state.reload()
            }
        }
    }
    property Connections writes: Connections {
        target: state.writer
        function onAvailableChanged() {
            state.dismiss()
            if (state.mounted) {
                state.reload()
            }
        }
        // Go проверил ответ сохранения. Оставляем подтверждённые значения
        // в форме на случай, если следующее чтение завершится ошибкой.
        function onFinished(query, reply) {
            if (!state.mounted || query.module !== "github") {
                return
            }
            state.message = reply.error || ""
            if (!reply.error) {
                if (query.kind === "save") {
                    state.snapshot = Object.assign({}, state.snapshot, {
                        project: query.project,
                        taskKind: query.taskKind
                    })
                }
                state.reset()
            }
            state.reload()
        }
    }

    property State.InboxWatch watcher: State.InboxWatch {
        reader: state.desk.readers.inboxWatch
        active: state.mounted && state.writer.available
        onInvalidated: state.refreshDue = true
    }
    property Timer refresh: Timer {
        interval: 800
        running: state.mounted && state.writer.available && state.refreshDue
            && !state.busy && !state.listing && !state.host.dialog
        onTriggered: state.reload()
    }

    // Подтверждение вебхука может прийти уже после закрытия настроек.
    // Пока сервер ждёт его, обновляем статус без повторного подключения.
    property Timer pending: Timer {
        interval: 5000
        repeat: true
        running: state.mounted && state.writer.available && !state.busy
            && !state.failure && !state.desk.settingsOpen && state.status?.connection === "connecting"
        onTriggered: state.reload()
    }
}
