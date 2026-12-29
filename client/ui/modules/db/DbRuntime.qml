pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"
import "../../state"

QtObject {
    id: db
    required property var nav
    required property var writer
    required property var watcher
    required property var monitor
    required property Operations registry
    readonly property var labels: nav.labels
    readonly property bool demo: !nav.desk.localMode
    readonly property bool mounted: nav.tool === "db" || nav.section === "db"
    readonly property bool available: nav.plugins.some(item => item.id === "db")
    readonly property bool hasAccess: sessions.some(s => s.agentAllowed && s.chatAccess)
    readonly property bool busy: action !== ""
    readonly property bool installing: ["running", "applying"].includes(job?.status)
    property string action: ""
    property string error: ""
    property string message: ""
    property string watchError: ""
    property bool watching: false
    property bool loaded: false
    property var profiles: []
    property var engines: []
    property var broken: []
    property var sessions: []
    property var openingProfile: null
    property var sessionProfiles: new Map()
    property var waiting: []
    property var job: null
    property string selected: ""
    property string requestId: ""
    readonly property var session: sessions.find(row => row.id === selected)
    readonly property var request: waiting.find(row => row.pid === requestId)
    property string queryId: ""
    property string owner: ""
    property string statement: ""
    property string preview: ""
    property string mode: "schema"
    property string table: ""
    property var result: null
    property var objects: []
    property bool partial: false
    property bool lost: false
    property bool cancelled: false
    signal completed(string kind, var result)
    signal reveal()
    signal disconnected()

    function engine(id) {
        return engines.find(row => row.id === id)
    }

    // У одноимённых проектов показываем идентификатор и в списке, и при входе.
    // Эта же подпись остаётся видимой перед отправкой ручного запроса.
    function project(id) {
        const catalog = nav.desk.catalog
        const title = catalog.project(id)?.title
        if (title && catalog.projects.some(p => p.id !== id && p.title === title)) {
            return id + " · " + title
        }
        return title || id
    }

    function info(item) {
        const name = engine(item.engine)?.label || item.engine
        return name + " · " + (item.via === "ssh" ? "SSH" : labels.dbDirect)
    }

    /**
     * Серверный список сессий не содержит адреса и имени БД, а профиль
     * можно изменить без смены id. Связываем вход только с известной целью
     * этого окна. Сессии других окон остаются доступны по собственным строкам.
     */
    function belongsTo(session, profile) {
        const source = sessionProfiles.get(session.id)

        return !!source && source.id === profile.id && session.profileId === profile.id
            && session.projectId === profile.projectId
            && session.engine === profile.engine && session.role === profile.role
            && session.via === profile.via && session.prod === profile.prod && session.label === profile.label
            && source.host === profile.host && source.port === profile.port
            && source.database === profile.database && source.user === profile.user
    }

    // Повторные соединения одного профиля занимают разные строки. Номер нужен
    // только для выбора глазами, в запросах всегда используется исходный id.
    function connectionNumber(item) {
        if (!item?.profileId) {
            return ""
        }
        const same = sessions.filter(row => row.profileId === item.profileId)
        const index = same.findIndex(row => row.id === item.id)
        return same.length > 1 && index >= 0 ? "#" + (index + 1) : ""
    }

    // Не оставляем на экране старые строки при смене рабочей БД.
    // Данные всей панели принадлежат только одному порту сервера.
    function clearRows() {
        queryId = ""
        owner = ""
        mode = "schema"
        statement = ""
        preview = ""
        table = ""
        objects = []
        partial = false
        result = null
        cancelled = false
    }

    // Сброс отменяет отложенные ответы всех очередей. Повторный вход
    // не должен показывать сведения и решения от предыдущего подключения.
    function clear() {
        writer.reset()
        watcher.reset()
        monitor.reset()
        watchTimer.stop()
        driverTimer.stop()
        watching = false
        action = ""
        loaded = false
        profiles = []
        engines = []
        broken = []
        selected = ""
        requestId = ""
        sessions = []
        openingProfile = null
        sessionProfiles = new Map()
        waiting = []
        job = null
        lost = false
        error = ""
        message = ""
        watchError = ""
        clearRows()
    }

    // Отказ в доступе требует очистки, даже если список плагинов не обновился.
    // Обычный сетевой сбой не говорит о закрытии сессии на сервере.
    function denied(code) {
        if (code !== "access" && code !== "dbDisabled") {
            return false
        }
        clear()
        watchError = code
        disconnected()
        return true
    }

    onAvailableChanged: {
        if (!available) {
            clear()
        }
    }

    /**
     * Запись и опрос разделены, чтобы инвалидация сессии не вытеснила команду.
     * Для входа помним сохранённый профиль без пароля до получения id сессии.
     */
    function send(kind, fields = {}) {
        if (busy || !available) {
            return false
        }
        error = ""
        message = ""
        if (kind === "open") {
            openingProfile = profiles.find(row => row.id === fields.id)
        }
        action = kind
        writer.fetch(Object.assign({}, fields, {
            module: "db",
            kind: kind
        }))
        return true
    }

    // Свежий снимок после записи важнее уже запущенного опроса.
    // Сброс очереди помечает предыдущий ответ устаревшим.
    function refresh() {
        if (!available) {
            return
        }
        watchTimer.stop()
        watcher.reset()
        watching = true
        watcher.fetch({
            module: "db",
            kind: "watch"
        })
    }

    // В широкой панели схема видна и после ручной команды. Обновление читает
    // только список объектов и никогда не отправляет повторно текст редактора.
    function loadSchema() {
        if (!session || busy || queryId) {
            return
        }

        const driver = engine(session.engine)
        if (!driver?.capabilities.schema) {
            mode = "console"
            return
        }

        owner = selected
        send("schema", {
            id: selected,
            browse: driver.capabilities.browse
        })
    }

    /**
     * Повторный запуск SQL доступен только явным действием. Ограничиваем
     * полёт одним запросом в окне и связываем опрос с исходной сессией.
     */
    function run(mode, value) {
        if (!session || queryId || busy) {
            return
        }
        const console = mode === "console"
        const kind = console ? "query" : "browse"
        const browse = engine(session.engine)?.capabilities.browse || ""
        if (!send(kind, {
            id: selected,
            mode: mode,
            text: value,
            browse: browse
        })) {
            return
        }
        db.mode = mode
        table = console ? "" : value
        owner = selected
        result = null
        cancelled = false
    }

    // При смене таблицы обновляем только нетронутый шаблон. Ошибка просмотра
    // убирает прежний шаблон, сохраняя собственную команду пользователя.
    function updatePreview(value) {
        if (!statement || statement === preview) {
            statement = value
        }
        preview = value
    }

    /**
     * Уход со страницы не обрывает наблюдение за выполнением. Запросить
     * результат другой сессии по старому идентификатору нельзя.
     */
    function finish(kind, page) {
        if (denied(page.error)) {
            return
        }
        if (kind === "open") {
            if (!page.error && page.id && openingProfile) {
                sessionProfiles = new Map(sessionProfiles).set(page.id, openingProfile)
            }
            openingProfile = null
        }
        action = ""
        error = page.error || ""
        message = page.message || ""
        if (kind === "browse" && owner && owner === selected) {
            updatePreview(error ? "" : page.previewText || "")
        }
        if (error) {
            if (kind === "job") {
                job = null
            }
            if (["grant", "revoke", "answer", "inspect", "close", "open", "openSSH"].includes(kind)) {
                refresh()
            }
            return
        }

        if (kind === "list") {
            profiles = page.profiles || []
            engines = page.engines || []
            broken = page.broken || []
            loaded = true
        } else if (kind === "query" || kind === "browse") {
            if (owner && owner === selected) {
                queryId = page.id
            }
        } else if (kind === "schema" && owner === selected) {
            objects = page.objects || []
            partial = !!page.result?.truncated
            if (mode === "schema") {
                result = objects.length ? null : page.result || null
            }
        } else if (kind === "cancel") {
            queryId = ""
            cancelled = true
        } else if (["install", "apply", "job", "currentJob", "cancelJob"].includes(kind)) {
            job = page.job || null
            if (installing) {
                driverTimer.restart()
            }
        }

        if (["open", "close", "grant", "revoke", "answer", "remove", "example", "closeSSH"].includes(kind)) {
            refresh()
        }
        completed(kind, page)
    }

    /**
     * Потерянная сессия не заменяется подключением с такой же меткой.
     * Временная ошибка чтения показывает причину, а не пустой каталог.
     */
    function sync(page) {
        if (denied(page.error || page.reviewError)) {
            return
        }
        watching = false
        watchError = page.error || page.reviewError || ""
        if (page.error) {
            waiting = []
        }
        if (!page.error) {
            // Массив служит моделью списка. Повторная установка тех же данных
            // уничтожает делегаты при каждом опросе и сбрасывает прокрутку.
            const next = page.sessions || []
            if (JSON.stringify(next) !== JSON.stringify(sessions)) {
                for (const id of sessionProfiles.keys()) {
                    if (!next.some(row => row.id === id)) {
                        sessionProfiles.delete(id)
                    }
                }
                sessions = next
            }
            const questions = (page.waiting || []).filter(r => sessions.some(s =>
                s.id === r.sessionId && s.chatAccess?.chatKey === r.chatKey && s.agentAllowed))
            // Опрос приносит только идентификаторы. Полное содержимое вопроса
            // запрашивает сама панель при явном переходе на экран подтверждения.
            if (waiting.length !== questions.length
                || waiting.some((item, i) => item.pid !== questions[i].pid)) {
                waiting = questions
            }
            if (selected && !session) {
                selected = ""
                lost = true
                clearRows()
                disconnected()
            }
        }
        if (requestId && !request) {
            requestId = ""
        }
        if (mounted || hasAccess) {
            watchTimer.restart()
        }
    }

    property Connections writes: Connections {
        target: db.writer
        function onReceived(page) {
            if (db.action) {
                db.finish(db.action, page)
            }
        }
    }
    property Connections changes: Connections {
        target: db.watcher
        function onReceived(page) {
            if (db.watching) {
                db.sync(page)
            }
        }
    }
    property Timer watchTimer: Timer {
        interval: 1800
        onTriggered: {
            if (db.mounted || db.hasAccess) {
                db.refresh()
            }
        }
    }
    property Timer driverTimer: Timer {
        interval: 1200
        onTriggered: {
            if (db.installing && !db.send("job", {id: db.job.id})) {
                restart()
            }
        }
    }
    property OperationMonitor progress: OperationMonitor {
        reader: db.monitor
        interval: 420
        request: db.queryId ? {
            module: "db",
            id: db.queryId,
            sessionId: db.owner
        } : null
        onReceived: page => {
            if (db.denied(page.error) || page.state === "running") {
                return
            }
            db.queryId = ""
            db.cancelled = page.state === "cancelled"
            db.error = page.error || ""
            db.message = page.message || ""
            db.result = page.result || null
        }
    }
    property Operation activity: Operation {
        registry: db.registry
        running: db.busy || !!db.queryId || db.installing || db.waiting.length > 0
        symbol: db.waiting.length ? "shield" : "db"
        label: db.waiting.length ? db.labels.dbDecision : db.queryId || db.installing ? db.labels.db : ""
        description: db.labels.db
        onActivate: {
            db.nav.desk.focusMode = false
            if (!db.mounted) {
                db.nav.tool = "db"
            }
            Qt.callLater(db.reveal)
        }
    }
}
