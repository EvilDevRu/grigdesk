import QtQuick
import "../../state"

QtObject {
    id: ssh
    required property var readers
    required property Operations operations
    required property bool available
    required property bool localMode
    required property bool visible
    required property string chatId
    required property string chatTitle
    required property bool canQuote
    required property bool undoable

    property var profiles: []
    property var sessions: []
    property var selected: null
    property var target: null
    property var check: null
    property var request: null
    property string failure: ""
    property string issue: ""
    property string accessError: ""
    property bool loading: false
    property bool ready: false
    property bool initialized: false
    property bool dirty: false
    property string proposal: ""
    property var commandLines: []
    property string recipient: ""
    readonly property bool busy: !!request
    readonly property bool probing: request?.kind === "probe"
    readonly property bool writingAccess: request?.kind === "grant" || request?.kind === "revoke"
        || request?.kind === "approval"
    readonly property string sessionId: selected?.id || ""
    readonly property var live: sessionId ? sessions.find(s => s.id === sessionId) : null
    readonly property bool lost: !!selected && !live && ready
    signal saved()
    signal opened(bool userChoice)
    signal reviewing()

    onSessionIdChanged: accessError = ""

    property Operation operation: Operation {
        registry: ssh.operations
        running: ssh.busy
    }
    property Timer refreshTimer: Timer {
        interval: ssh.visible && !ssh.live ? 10000 : 45000
        running: ssh.available && ssh.localMode && (ssh.visible || ssh.sessions.length > 0)
        repeat: true
        onTriggered: ssh.refresh()
    }

    /**
     * Карточку поставляет системный плагин. Переключение порта сначала
     * снимает её с панели, очищая старый выбор и все отложенные ответы.
     */
    function reset() {
        readers.sshList.reset()
        readers.sshAction.reset()
        profiles = []
        sessions = []
        selected = null
        request = null
        failure = ""
        dirty = false
        loading = false
        ready = false
        cancelLogin()
        dismiss()
        refresh()
    }

    // Уведомления не содержат нового списка доступов. Если запрос уже идёт,
    // читаем ещё один снимок только после завершения текущего действия.
    function invalidate() {
        dirty = true
        refresh()
    }

    function refresh() {
        if (available && !busy && !loading) {
            dirty = false
            loading = true
            readers.sshList.fetch({module: "ssh", kind: "list"})
        }
    }

    /**
     * Один снимок списка не прерывает работу с тем же терминалом. Форму
     * входа с изменившимся адресом закрываем до следующей проверки ключа.
     */
    function accept(page) {
        loading = false
        failure = page.error || ""
        if (failure) {
            return
        }

        const directory = page.directory
        if (JSON.stringify(profiles) !== JSON.stringify(directory.connections)) {
            profiles = Array.from(directory.connections)
            if (target && !profiles.some(p => JSON.stringify(p) === JSON.stringify(target))) {
                cancelLogin()
                failure = "sshProfileChanged"
            }
        }
        if (JSON.stringify(sessions) !== JSON.stringify(directory.sessions)) {
            sessions = Array.from(directory.sessions)
        }
        if (live) {
            selected = live
        }
        ready = true
    }

    /**
     * Все записи сериализованы. Чтение, начатое до записи, не должно
     * перетереть новый выбор. Пароль не сохраняем даже в ожидающей операции.
     */
    function perform(kind, fields, password = "") {
        if (busy || !available) {
            return false
        }

        const query = Object.assign({module: "ssh", kind: kind}, fields)

        readers.sshList.reset()
        loading = false
        request = query

        if (writingAccess) {
            accessError = ""
        } else {
            issue = ""
        }

        if (kind === "open") {
            if (!readers.sshAction.login(query, password)) {
                request = null
                issue = "sshOpenFailed"

                return false
            }
        } else {
            readers.sshAction.fetch(query)
        }

        return true
    }

    /**
     * Между нажатием и отпусканием тумблера другое окно могло изменить доступ.
     * Устаревший клик не должен выдать допуск вместо ожидаемого отзыва.
     */
    function toggleAccess(shown, approval = false) {
        if (!shown || !live || shown.id !== live.id || shown.generation !== live.generation
            || shown.agentAllowed !== live.agentAllowed || typeof shown.agentAllowed !== "boolean"
            || shown.agentAutoApprove !== live.agentAutoApprove
            || (!shown.agentAllowed && failure)) {
            return
        }

        if (!approval) {
            perform(shown.agentAllowed ? "revoke" : "grant", {id: shown.id})
            return
        }

        if (!shown.agentAllowed || typeof shown.agentAutoApprove !== "boolean"
            || (!shown.agentAutoApprove && failure)) {
            return
        }

        perform("approval", {
            id: shown.id,
            generation: shown.generation,
            autoApprove: !shown.agentAutoApprove
        })
    }

    /**
     * Ответ меняет только исходную сессию. При ошибке сохраняем последнее
     * подтверждённое положение тумблера и повторно читаем серверный список.
     */
    function completeAccess(job, page) {
        const updated = page.session
        const modeMatches = job.kind === "approval"
            ? updated?.agentAutoApprove === job.autoApprove && updated.generation === job.generation + 1
            : !updated?.agentAutoApprove

        if (page.error || updated?.id !== job.id || updated.agentAllowed !== (job.kind !== "revoke")
            || !modeMatches) {
            if (sessionId === job.id) {
                accessError = page.error || "invalid"
            }
        } else {
            sessions = sessions.map(s => s.id === job.id ? updated : s)

            if (sessionId === job.id && live) {
                selected = live
            }
        }

        refresh()
    }

    /**
     * Ответ проверки относится только к видимой форме. Завершившийся вход
     * сохраняет сессию и при закрытой панели, не открывая её самовольно.
     */
    function complete(page) {
        const job = request
        const access = writingAccess

        request = null

        if (!job) {
            return
        }

        if (access) {
            completeAccess(job, page)

            return
        }

        issue = page.error || ""

        if (issue) {
            if (job.kind !== "open" || issue !== "sshOpenFailed") {
                check = null
            }

            refresh()

            return
        }

        if (page.check) {
            if (target?.id === job.profile.id) {
                check = page.check
            }
            return
        }
        if (job.kind === "open") {
            sessions = sessions.concat([page.session])
            show(page.session, false)
        } else if (job.kind === "close") {
            sessions = sessions.filter(s => s.id !== job.id)
            if (selected?.id === job.id) {
                browse()
            }
        } else if (job.kind === "save" || job.kind === "remove") {
            if (job.kind === "remove" && selected?.connectionId === job.profile.id) {
                browse()
            }
            cancelLogin()
            saved()
        }
        refresh()
    }

    /**
     * У изменённого профиля может остаться сессия со старым адресом.
     * Она доступна по своей строке, но новый адрес не должен открывать старую оболочку.
     */
    function belongsTo(session, profile) {
        return session.connectionId === profile.id && session.projectId === profile.projectId
            && session.host === profile.host && session.port === profile.port && session.user === profile.user
            && session.label === profile.label && session.role === profile.role
    }

    /**
     * Проверку отпечатка можно прервать при выборе другого сервера.
     * Сброс очереди отбросит поздний ответ. Начатую запись или вход не прерываем.
     */
    function cancelLogin() {
        if (probing) {
            readers.sshAction.reset()
            request = null
        }

        target = null
        check = null
        issue = ""
    }

    function probe(profile) {
        if (!busy || probing) {
            cancelLogin()
            target = profile
            perform("probe", {profile: profile})
        }
    }

    /**
     * Выбор другой сессии сбрасывает адресованную предыдущей вставку.
     * При выборе первого получателя по запросу из чата открываем просмотр.
     */
    function show(session, userChoice = true) {
        cancelLogin()
        if (recipient && recipient !== session.id) {
            dismiss()
        }
        selected = session
        if (proposal) {
            recipient = session.id
        }
        opened(userChoice)
    }

    function browse() {
        selected = null
        issue = ""
        dismiss()
    }

    /**
     * Только для блока из чата предлагаем выбор по номеру исходной строки.
     * Пробелы внутри непустых строк сохраняем, буфер обмена проверяем целиком.
     */
    function stage(text, source = "clipboard") {
        if (lost) {
            browse()
        }

        commandLines = source === "chat" && text.includes("\n")
            ? text.split(/\r?\n/).map((line, index) => ({
                id: String(index),
                label: (index + 1) + " · " + line,
                text: line
            })).filter(item => item.text.trim())
            : []
        proposal = text
        recipient = live?.id || ""
        reviewing()
    }

    function dismiss() {
        commandLines = []
        proposal = ""
        recipient = ""
    }

    property Connections listener: Connections {
        target: ssh.readers.sshList
        function onReceived(page) {
            ssh.accept(page)
            if (ssh.dirty) {
                ssh.refresh()
            }
        }
    }
    property Connections actions: Connections {
        target: ssh.readers.sshAction
        function onReceived(page) {
            ssh.complete(page)
            if (ssh.dirty) {
                ssh.refresh()
            }
        }
    }
    onAvailableChanged: {
        if (initialized) {
            reset()
        }
    }
    Component.onCompleted: {
        initialized = true
        refresh()
    }
}
