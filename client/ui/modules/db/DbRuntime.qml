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
    property bool scopedGrants: false
    property bool changingAccess: false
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
    property bool applyingEdit: false
    property string editNotice: ""
    property string owner: ""
    property string statement: ""
    property string preview: ""
    property string mode: "schema"
    property string table: ""
    property var result: null
    property var objects: []
    property var views: []
    property string databaseName: ""
    readonly property DbPages tabs: DbPages { db: db }
    property var pageRequest: null
    property var previousPage: null
    property string metaMode: ""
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
        applyingEdit = false
        editNotice = ""
        tabs.clear()
        objects = []
        views = []
        databaseName = ""
        pageRequest = null
        previousPage = null
        metaMode = ""
        partial = false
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
        scopedGrants = false
        changingAccess = false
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
        if (["grant", "scope", "revoke"].includes(kind)) {
            changingAccess = true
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
            mode: driver.capabilities.metadata?.includes("objects") ? "objects" : "",
            browse: driver.capabilities.browse
        })
    }

    /**
     * Повторный запуск SQL доступен только явным действием. Ограничиваем
     * полёт одним запросом в окне и связываем опрос с исходной сессией.
     */
    function run(mode, value, options = {}) {
        if (!session || queryId || busy) {
            return
        }
        const manual = mode === "console"
        const kind = manual ? "query" : "browse"
        const browse = engine(session.engine)?.capabilities.browse || ""
        if (!send(kind, {
            id: selected,
            mode: mode,
            text: value,
            browse: browse,
            where: options.where || "",
            limit: options.limit || 0,
            offset: options.offset || 0,
            params: options.params || []
        })) {
            return
        }
        // Сохраняем только предыдущую страницу того же объекта. После записи
        // старый снимок восстанавливать нельзя, он мог уже измениться в БД.
        previousPage = mode === "data" && options.id === selected && tabs.canPage && !!result
            && table === value ? tabs.snapshot() : null
        editNotice = ""
        tabs.clearSelection()
        tabs.properties = mode === "structure"
        if (mode === "data") {
            const next = options.offset || 0
            if (!next || tabs.condition !== (options.where || "") || tabs.limit !== options.limit) {
                tabs.earlier = []
            } else if (next > tabs.offset) {
                tabs.earlier = tabs.earlier.concat([tabs.offset])
            } else if (next < tabs.offset) {
                tabs.earlier = tabs.earlier.slice(0, -1)
            }
            tabs.limit = options.limit || 100
            tabs.offset = next
            tabs.condition = options.where || ""
            tabs.whereText = tabs.condition
        }
        db.mode = mode
        table = manual ? "" : value
        owner = selected
        result = null
        cancelled = false
    }

    // При ошибке WHERE оставляем последний успешный результат, исходный SQL
    // и введённое условие. Отложенный ответ другой сессии уже не имеет снимка.
    function restorePage() {
        const previous = previousPage
        previousPage = null
        if (previous && owner && selected === owner && previous.table === table) {
            tabs.restore(previous)
        }
    }

    /**
     * Новые условия проходят генератор Go перед показом подтверждения.
     * Редактирование черновика не изменяет текущую страницу выборки.
     */
    function preparePage(where, limit, offset) {
        if (tabs.locked || !table || engine(session?.engine)?.capabilities.browse !== "tables") {
            return
        }
        owner = selected
        pageRequest = {
            id: selected,
            mode: "data",
            browse: "tables",
            text: table,
            where: where.trim(),
            limit: limit,
            offset: offset
        }
        send("prepareBrowse", pageRequest)
    }

    /**
     * Свойства и связи читаются только в открытой вкладке и одним
     * действием. В консоли не выполняется текст, полученный в DDL.
     */
    function describe(part) {
        if (tabs.locked || !session || !table) {
            return
        }
        owner = selected
        metaMode = part
        send("metadata", {
            id: selected,
            mode: part === "diagram" ? "relations" : part,
            text: table
        })
    }

    /**
     * Запись идёт тем же путём, что и ручная команда. Параметры передаются
     * только при явном согласии и не становятся текстом SQL-редактора.
     */
    function saveCell(plan) {
        if (tabs.locked || session?.role !== "write" || !plan || !tabs.canPage || tabs.condition) {
            return false
        }
        owner = selected
        editNotice = ""
        applyingEdit = send("query", {
            id: selected,
            text: plan.text,
            params: plan.params
        })
        return applyingEdit
    }

    /**
     * Не повторяем запись при сетевом сбое и не рисуем предложенное значение
     * как сохранённое. После UPDATE запрашиваем ту же страницу без ручного SQL.
     */
    function finishEdit(page) {
        applyingEdit = false
        if (page.error || page.state !== "done" || !session || owner !== selected) {
            editNotice = "dbCheckAfterEdit"
            return
        }
        const field = page.result?.fields.indexOf("affectedRows") ?? -1
        const rows = page.result?.rows?.[0]?.[field]
        const target = table
        const options = {
            offset: tabs.offset,
            limit: tabs.limit
        }
        run("data", target, options)
        editNotice = rows === "1" ? "dbCellSaved" : rows === "0" ? "dbCellConflict" : "dbCheckAfterEdit"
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
            if (kind === "query" && applyingEdit) {
                editNotice = "dbCheckAfterEdit"
                applyingEdit = false
            }
            if (kind === "browse") {
                restorePage()
            }
            if (kind === "prepareBrowse") {
                pageRequest = null
            }
            if (kind === "job") {
                job = null
            }
            const access = ["grant", "scope", "revoke", "answer", "inspect", "close", "open", "openSSH"]
            if (access.includes(kind)) {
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
        } else if (kind === "metadata" && owner && owner === selected) {
            editNotice = ""
            tabs.clearSelection()
            tabs.properties = metaMode !== "diagram"
            mode = metaMode
            result = page.result || null
            cancelled = false
        } else if (kind === "schema" && owner && owner === selected) {
            objects = page.objects || []
            views = page.views || []
            databaseName = page.database || sessionProfiles.get(selected)?.database || ""
            partial = !!page.result?.truncated
            if (mode === "schema") {
                result = objects.length ? null : page.result || null
            }
        } else if (kind === "cancel") {
            if (applyingEdit) {
                applyingEdit = false
                editNotice = "dbCheckAfterEdit"
            }
            queryId = ""
            restorePage()
            cancelled = true
        } else if (["install", "apply", "job", "currentJob", "cancelJob"].includes(kind)) {
            job = page.job || null
            if (installing) {
                driverTimer.restart()
            }
        }

        const changes = [
            "open", "close", "grant", "scope", "revoke", "answer", "remove", "example", "closeSSH"
        ]
        if (changes.includes(kind)) {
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
        if (!["grant", "scope", "revoke"].includes(action)) {
            changingAccess = false
        }
        watchError = page.error || page.reviewError || ""
        if (page.error) {
            waiting = []
        }
        if (!page.error) {
            scopedGrants = page.scopedGrants === true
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
            const query = db.queryId
            db.queryId = ""
            db.cancelled = page.state === "cancelled"
            db.error = page.error || ""
            db.message = page.message || ""
            if (db.applyingEdit) {
                db.finishEdit(page)
                return
            }
            if (db.previousPage && (db.cancelled || page.error || !page.result)) {
                db.restorePage()
                db.cancelled = page.state === "cancelled"
                return
            }
            db.previousPage = null
            db.tabs.elapsed = page.elapsedMs || 0
            db.result = page.result ? Object.assign({}, page.result, {queryId: query}) : null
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
