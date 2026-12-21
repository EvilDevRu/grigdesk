import QtQuick
import "../../services"

QtObject {
    id: state
    required property var host
    required property var memory
    readonly property var desk: host.nav.desk
    readonly property var labels: desk.labels
    readonly property var readers: desk.readers
    readonly property var writer: desk.channelWriter
    readonly property var status: snapshot?.status
    readonly property var bot: status?.bot
    readonly property var policy: snapshot?.policy
    readonly property var channel: snapshot?.channel
    readonly property bool active: channel?.participation === "active"
    readonly property bool connected: status?.connection === "connected" && !!bot?.configured
    readonly property bool available: !!channel && host.nav.plugins.some(p => p.id === "inbox")
    readonly property bool writing: writer.running
    readonly property bool writable: connected && writer.available && !writing && !loading && !failure
    readonly property bool editable: writable && !!policy && !conflict
    readonly property var current: directory.addresses.find(row => row.key === selected) || null
    readonly property var cards: feed?.items || []
    readonly property var item: cards.find(row => row.ref === chosen) ||
        cards.find(row => row.messages.some(message => !message.decision)) || cards[0] || null
    readonly property bool canRead: available && !!current?.chat.id
        && (!!current?.effective || !!current?.assigned) && !!policy && !failure
    readonly property string connectionLabel: connected ? labels.tgConnected
        : status?.connection === "degraded" ? labels.tgDegraded
        : status?.connection === "disconnected" ? labels.tgDisconnected : labels.loading
    readonly property string intakeLabel: !available ? labels.tgInboxUnavailable
        : active ? labels.tgIntakeOn : labels.tgIntakeOff

    property var snapshot: null
    property var tracker: null
    property var feed: null
    property string failure: ""
    property string sourceFailure: ""
    property string message: ""
    property bool warning: false
    property bool loading: true
    property bool reading: false
    property bool mounted: false
    property bool conflict: false
    property bool botPage: !!memory.botPage
    property string pane: memory.pane || "list"
    property string selected: memory.selected || ""
    property string chosen: ""
    property var topics: ({})
    property var topicsFailed: ({})
    property string topicRequest: ""
    property bool refreshDue: false
    signal confirm(string title, string explanation, string action, var accept)
    signal resetSecrets()

    readonly property RuleDraft draft: RuleDraft {}
    readonly property TelegramDirectory directory: TelegramDirectory {
        labels: state.labels
        chats: state.snapshot?.chats || []
        rules: state.policy?.rules || []
        topics: state.topics
        onSearchChanged: state.loadTopics()
        onProjectChanged: state.loadTopics()
        onUncoveredChanged: state.loadTopics()
    }

    function projectTitle(id) {
        return snapshot?.projectNames?.[id] || host.context.catalog.project(id)?.title || id
    }

    // В списке для сегодняшних сообщений хватает времени. В обсуждении
    // перед группой сообщений показываем день на языке приложения.
    function date(seconds, shortTime = false) {
        if (!seconds) {
            return ""
        }
        const stamp = seconds * 1000
        const day = Format.day(stamp, Date.now())
        if (day === "today" && shortTime) {
            return Format.time(stamp)
        }
        return day === "earlier" ? Format.date(stamp, shortTime) : labels[day]
    }

    // Подтверждение исчезает само. Ошибку оставляем на экране, пока
    // человек не решит, повторять действие или обновлять данные.
    function report(key, error = false) {
        message = key
        warning = error
        dismiss.stop()
        if (key && !error) {
            dismiss.start()
        }
    }

    property Timer toast: Timer {
        id: dismiss
        interval: 4000
        onTriggered: state.message = ""
    }

    function guard(proceed) {
        if (draft.dirty) {
            confirm(labels.tgDiscard, labels.tgDiscardDetail, labels.tgDiscardAction, proceed)
        } else {
            proceed()
        }
    }

    // Перечитываем адреса, сохраняя выбор по паре чат/тема. При смене бота
    // старые выбор, черновик и справочники не должны попасть в новую форму.
    function reload(manual = false) {
        if (!mounted) {
            return
        }
        if (writing) {
            loading = false
            refreshDue = true
            return
        }
        if (manual) {
            guard(() => {
                draft.load(null)
                directory.manual = null
                report("")
                tracker = null
                topicsFailed = {}
                reload()
            })
            return
        }
        refreshDue = false
        loading = true
        host.reader.fetch({
            module: "telegram",
            kind: "list"
        })
    }

    // Снимки разных владельцев никогда не объединяем. Повторный ответ
    // того же бота может обновить подпись, но не введённые человеком поля.
    function receive(reply) {
        loading = false
        failure = reply.error || ""
        if (failure) {
            feed = null
            return
        }
        const previous = bot?.botId || memory.botId
        const changed = previous && previous !== reply.status.bot.botId
        if (changed) {
            resetSecrets()
            draft.load(null)
            directory.expanded = {}
            directory.search = ""
            directory.project = ""
            directory.uncovered = false
            selected = ""
            pane = "list"
            memory.draft = null
            tracker = null
            topics = {}
            topicsFailed = {}
            directory.manual = null
            memory.topic = null
        }
        if (!snapshot && !changed) {
            directory.manual = memory.draft?.manual || null
            if (memory.topic) {
                const restored = {}
                restored[String(memory.topic.chatId)] = [memory.topic.row]
                topics = restored
            }
        }
        readers.telegramTopics.reset()
        topicRequest = ""
        snapshot = reply
        conflict = draft.dirty && conflict
        if (!bot?.botId && !bot?.configured) {
            botPage = true
        }
        if (!tracker && bot?.botId) {
            readers.telegramTracker.fetch({
                module: "telegram",
                kind: "tracker"
            })
        }
        const first = directory.groups[0]
        if (!current) {
            selected = first?.children[0]?.key || first?.key || ""
        }
        if (current && (current.thread || (!memory.botId && first?.forum))) {
            const open = Object.assign({}, directory.expanded)
            open[directory.key(current.chat, 0)] = true
            directory.expanded = open
        }
        if (!draft.dirty) {
            draft.load(current)
            restoreDraft()
        } else if (draft.row?.key !== selected || memory.fingerprint !== policy?.policyFingerprint) {
            conflict = true
        }
        memory.botId = bot?.botId
        memory.fingerprint = policy?.policyFingerprint
        loadTopics(true)
        readSource()
    }

    // В памяти вкладки остаются только несохранённые поля правила, без
    // сообщений и секретов. Даже после ухода запись проверяет исходную версию.
    function restoreDraft() {
        const saved = memory.draft
        memory.draft = null
        if (!saved) {
            return
        }
        if (saved.key !== selected || saved.fingerprint !== policy?.policyFingerprint) {
            report("tgChanged", true)
            return
        }
        draft.value = saved.value
        draft.confidence = saved.confidence
        draft.daily = saved.daily
    }

    // Сохраняем адрес выбранной темы для следующего открытия до ответа архива.
    // Текст обращения, токен и одноразовый код в память страницы не попадают.
    function leave() {
        mounted = false
        resetSecrets()
        memory.botPage = botPage
        memory.pane = pane
        memory.selected = selected
        memory.search = directory.search
        memory.expanded = directory.expanded
        memory.uncovered = directory.uncovered
        memory.project = directory.project
        memory.topic = current?.thread && current.chat.id ? {
            chatId: current.chat.id,
            row: {
                id: current.thread,
                title: current.title
            }
        } : null
        if (draft.dirty && !conflict) {
            memory.draft = {
                value: draft.value,
                confidence: draft.confidence,
                daily: draft.daily,
                manual: directory.manual,
                key: selected,
                fingerprint: policy?.policyFingerprint
            }
        }
        for (const reader of [readers.telegramTopics, readers.telegramSource, readers.telegramTracker,
                              readers.inboxWatch]) {
            reader.reset()
        }
    }

    // Темы поднимаются по раскрытию форума. Поиск и фильтры последовательно
    // обходят ещё не загруженные форумы, без параллельного запроса на каждый.
    property var visited: ({})
    function loadTopics(restart = false) {
        if (restart === true) {
            visited = {}
        }
        if (!mounted || topicRequest || !bot?.botId || failure || loading) {
            return
        }
        const row = directory.groups.find(group => group.forum && group.chat.id && !group.chat.synthetic
            && directory.isOpen(group) && !visited[String(group.chat.id)])
        if (!row) {
            return
        }
        topicRequest = String(row.chat.id)
        readers.telegramTopics.fetch({
            module: "telegram",
            kind: "topics",
            botId: bot.botId,
            chatId: row.chat.id
        })
    }

    function toggle(group) {
        directory.toggle(group)
        loadTopics()
    }

    // Переход на соседнюю строку меняет и форму, и источник обсуждения.
    // Выбор того же адреса при смене ширины сохраняет локальный черновик.
    function select(row, screen = "thread") {
        if (selected === row.key) {
            pane = screen
            return
        }
        guard(() => {
            report("")
            const key = row.key
            directory.manual = null
            selected = key
            chosen = ""
            pane = screen
            draft.load(current)
            readSource()
        })
    }

    // У публичного имени может уже быть услышанный числовой адрес.
    // В каталоге выбираем настоящую строку, сохраняя введённый способ привязки.
    function manualRule(chat, thread) {
        guard(() => {
            const address = {
                chatId: chat.id || null,
                username: chat.id ? null : chat.username,
                threadId: thread || null
            }
            directory.manual = address
            const group = directory.groups.find(item => directory.match(item.chat, address))
            selected = directory.key(group?.chat || chat, thread)
            if (thread && group && !directory.expanded[group.key]) {
                directory.toggle(group)
            }
            chosen = ""
            directory.search = ""
            directory.uncovered = false
            directory.project = ""
            pane = "rule"
            draft.load(current)
            readSource()
        })
    }

    // Сброс очереди помечает предыдущий ответ устаревшим, в том числе
    // когда ввод в поиске или переход между темами опережает локальный сервер.
    function readSource() {
        readers.telegramSource.reset()
        feed = null
        sourceFailure = ""
        reading = canRead
        if (reading) {
            readers.telegramSource.fetch({
                module: "telegram",
                kind: "source",
                botId: bot.botId,
                chatId: current.chat.id,
                threadId: current.thread
            })
        }
    }

    function openInbox() {
        if (item && current && available) {
            host.events.openInbox({
                ref: item.ref,
                chatId: current.chat.id,
                threadId: current.thread
            })
        }
    }

    // Секрет передаётся отдельно от параметров операции. Пока грузится
    // состояние подключения, нельзя привязывать действие к прежнему боту.
    function submit(kind, fields = {}, secret = "") {
        if (writing || loading || !mounted || !writer.available) {
            return
        }

        const query = Object.assign({
            module: "telegram",
            kind,
            botId: bot?.botId || 0
        }, fields)
        report("")
        if (!writer.submit(query, secret, kind === "save" ? memory : null)) {
            report("invalid", true)
        }
    }

    // Подтверждение относится к конкретному адресу и снимку правил.
    // Доступ для агентов сервер меняет отдельной операцией.
    function changeRule(kind) {
        const target = current
        if (!target || !editable || (kind === "save"
                ? (!draft.dirty || !draft.valid) : (!target.rule || draft.dirty))) {
            return
        }

        const fields = {
            index: target.index,
            fingerprint: policy.policyFingerprint
        }
        if (kind === "save") {
            fields.rule = draft.serialize()
            if (!target.rule && directory.manual) {
                Object.assign(fields.rule, directory.manual)
            }
            submit(kind, fields)
        } else if (kind === "remove") {
            confirm(labels.tgRemove, labels.tgRemoveHint.replace("{title}", target.title), labels.tgDelete,
                () => submit(kind, fields))
        } else {
            fields.enabled = !target.rule.agentSearch
            const action = fields.enabled ? labels.tgGrant : labels.tgRevoke
            const hint = fields.enabled ? labels.tgGrantHint : labels.tgRevokeHint
            confirm(action, hint.replace("{title}", target.title), action, () => submit(kind, fields))
        }
    }

    function watch() {
        if (mounted && writer.available) {
            readers.inboxWatch.fetch({
                module: "inbox",
                kind: "watch"
            })
        }
    }

    Component.onCompleted: {
        directory.expanded = memory.expanded || {}
        directory.search = memory.search || ""
        directory.uncovered = !!memory.uncovered
        directory.project = memory.project || ""
        mounted = true
        reload()
        watch()
    }

    property Connections leaving: Connections {
        target: state.host
        function onLeaving() {
            state.leave()
        }
    }
    property Connections listResults: Connections {
        target: state.host.reader
        function onReceived(reply) {
            if (state.mounted) {
                state.receive(reply)
            }
        }
    }
    property Connections topicResults: Connections {
        target: state.readers.telegramTopics
        function onReceived(reply) {
            if (!state.mounted || !state.topicRequest) {
                return
            }
            const id = state.topicRequest
            const next = Object.assign({}, state.topics)
            const errors = Object.assign({}, state.topicsFailed)
            errors[id] = !!reply.error
            state.topicsFailed = errors
            state.visited[id] = true
            next[id] = reply.topics || []
            state.topics = next
            state.topicRequest = ""
            state.loadTopics()
        }
    }
    property Connections trackerResults: Connections {
        target: state.readers.telegramTracker
        function onReceived(reply) {
            if (state.mounted) {
                state.tracker = reply
            }
        }
    }
    property Connections sourceResults: Connections {
        target: state.readers.telegramSource
        function onReceived(reply) {
            if (state.mounted) {
                state.reading = false
                state.sourceFailure = reply.error || ""
                state.feed = reply.feed || null
            }
        }
    }
    property Connections writeResults: Connections {
        target: state.writer
        // При обрыве связи не оставляем открытым подтверждение для старой
        // сессии. После восстановления сверяем бота и версию черновика.
        function onAvailableChanged() {
            if (!state.mounted) {
                return
            }
            if (!state.writer.available) {
                reconnect.stop()
                state.readers.inboxWatch.reset()
                state.resetSecrets()
                return
            }
            state.watch()
            state.reload()
        }

        function onFinished(query, reply) {
            if (!state.mounted || query.module !== "telegram") {
                return
            }
            if (reply.error) {
                state.report(reply.error, true)
                state.conflict = ["tgChanged", "tgUncertain", "expired"].includes(reply.error)
                if (!state.snapshot || (state.conflict && !state.draft.dirty)) {
                    state.reload()
                }
                return
            }
            if (["save", "remove", "agent"].includes(query.kind)) {
                state.draft.load(null)
                state.directory.manual = null
                state.memory.draft = null
            }
            state.report(query.kind === "pult" ? "tgCodeSent" : "tgUpdated")
            state.reload()
        }
    }
    property Connections watcher: Connections {
        target: state.readers.inboxWatch
        function onReceived(reply) {
            if (!state.mounted) {
                return
            }
            if (reply.error) {
                reconnect.restart()
                return
            }
            state.watch()
            if (reply.changed) {
                state.refreshDue = true
            }
        }
    }

    // События служат поводом перечитать снимок. Форма с локальными правками
    // не заменяется фоновым ответом; CAS всё равно защищает сохранение.
    property Timer refresh: Timer {
        interval: 800
        running: state.mounted && state.writer.available && state.refreshDue && !state.draft.dirty
            && !state.loading && !state.writing && !state.host.dialog
        onTriggered: state.reload()
    }
    property Timer reconnect: Timer {
        id: reconnect
        interval: 5000
        onTriggered: {
            state.watch()
            state.refreshDue = true
        }
    }
}
