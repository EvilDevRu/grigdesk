pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/state" as State
import "../../client/ui/modules/db" as Database

TestCase {
    id: test
    name: "Database"
    width: 420
    height: 640
    visible: true
    when: windowShown

    readonly property var runtime: db
    readonly property var projects: [
        {id: "local", title: "Test"},
        {id: "other", title: "Test"}
    ]
    readonly property var granted: ({
        id: "session",
        engine: "example",
        agentAllowed: true,
        chatAccess: {chatKey: "chat"}
    })
    readonly property var first: ({
        pid: "first",
        sessionId: "session",
        chatKey: "chat",
        phase: "execute"
    })

    component Channel: QtObject {
        property var sent: []
        signal received(var page)
        function reset() {
            sent = []
        }
        function fetch(request) {
            sent = sent.concat([request])
        }
    }

    Channel { id: writerStub }
    Channel { id: watcherStub }
    Channel { id: monitorStub }
    State.Operations { id: jobs }
    QtObject {
        id: navigation
        readonly property string section: "chats"
        property string tool: ""
        readonly property var desk: ({
            localMode: true,
            catalog: {
                projects: test.projects,
                project: id => test.projects.find(p => p.id === id)
            }
        })
        readonly property var labels: new Proxy({}, {
            get: (values, key) => String(key)
        })
        property var plugins: [{id: "db"}]
    }
    Database.DbRuntime {
        id: db
        nav: navigation
        registry: jobs
        writer: writerStub
        watcher: watcherStub
        monitor: monitorStub
    }

    Component {
        id: catalog
        Database.DbCatalog {
            width: test.width
            height: test.height
            pane: QtObject {
                readonly property var db: test.runtime
                readonly property var labels: db.labels
                readonly property var host: ({
                    context: {
                        project: "other",
                        catalog: navigation.desk.catalog
                    }
                })
                property string search: ""
                property var collapsed: []
            }
        }
    }

    Component {
        id: grid
        Database.DbGrid {
            width: test.width
            height: test.height
            tabs: test.runtime.tabs
            labels: test.runtime.labels
            result: test.runtime.result
            needle: tabs.needle
            onPicked: row => tabs.cell = row
        }
    }

    /**
     * Индекс ячейки относится к исходному ответу до локального отбора.
     * Разделители внутри значения не влияют на выбор колонки в тексте.
     */
    function test_textGrid() {
        db.result = {
            fields: ["id", "value", "state"],
            rows: [
                ["88", "hidden", "empty"],
                ["9", "line | with\nseparator", "ready"],
                ["20", "=1+2", "ready"]
            ]
        }
        const data = createTemporaryObject(grid, test)
        db.tabs.needle = "ready"
        db.tabs.asText = true
        data.toggle(0, "id")
        compare(data.indices, [1, 2])
        data.toggle(0, "id")
        compare(data.indices, [2, 1])
        verify(data.formatted.text.includes("line | with\\nseparator"))
        data.chooseText(data.formatted.text.indexOf("separator"))
        compare(db.tabs.cell.column, 1)
        compare(db.tabs.cell.index, 1)
        data.chooseText(data.formatted.text.lastIndexOf("ready"))
        compare(db.tabs.cell.column, 2)
        compare(db.tabs.cell.index, 1)
        data.choose(0, 0)
        compare(db.tabs.cell.index, 2)
        verify(data.csv().includes("\"'=1+2\""))
        verify(!data.csv().includes("hidden"))
    }

    /**
     * Переключение документа сохраняет даже прокрутку за ползунок.
     * Позиции моноширинного текста и сетки не смешиваются.
     */
    function test_scrollRestored() {
        openExample()
        db.tabs.openSql()
        db.result = {
            fields: ["id", "name"],
            rows: Array.from({length: 100}, (_, i) => [String(i), "test " + i])
        }
        const data = createTemporaryObject(grid, test)
        const rows = findChild(data, "db-rows")
        const area = findChild(data, "db-text-scroll").contentItem
        tryVerify(() => rows.contentHeight > rows.height + 350)
        rows.contentY = 350
        db.tabs.openSql()
        db.tabs.select(0)
        tryCompare(rows, "contentY", 350)
        db.tabs.asText = true
        tryVerify(() => area.contentHeight > area.height + 210)
        area.contentY = 210
        db.tabs.select(1)
        db.tabs.select(0)
        tryCompare(area, "contentY", 210)
        db.tabs.asText = false
        tryCompare(rows, "contentY", 350)
        compare(writerStub.sent.length, 0)
    }

    /**
     * Сортировка не пропускает целые через double и сравнивает десятичные
     * дроби с разной длиной, сохраняя исходные позиции равных значений.
     */
    function test_exactSort() {
        db.result = {
            fields: ["id"],
            rows: [
                ["9007199254740993"], ["9007199254740992"], ["-99.03"], ["-100.10"],
                ["9.99"], [null], ["-0.00"], ["0"], ["1.00000000000000001"], ["1"], ["tag"]
            ]
        }
        const data = createTemporaryObject(grid, test)
        data.toggle(0, "id")
        compare(data.indices, [5, 3, 2, 6, 7, 9, 8, 4, 1, 0, 10])
        data.toggle(0, "id")
        compare(data.indices, [10, 0, 1, 4, 8, 9, 6, 7, 2, 3, 5])
    }

    Component {
        id: login
        Database.DbConnect {
            width: test.width
            height: test.height
            pane: QtObject {
                readonly property var db: test.runtime
                readonly property var labels: db.labels
                readonly property var projects: test.projects
                property string screen: "connect"
                property string tunnel: ""
                property var tunnels: []
                property var profile: ({
                    id: "reports",
                    label: "Reports",
                    projectId: "local",
                    engine: "mysql",
                    role: "read",
                    via: "direct",
                    host: "localhost",
                    port: 3306,
                    database: "reports",
                    user: "reader"
                })
            }
        }
    }

    // Проверки страниц и вкладок проходят через один пример движка.
    // Каждый сценарий начинает с пустой выдачи и того же проекта чата.
    function openExample() {
        db.engines = [{
            id: "example",
            capabilities: {
                schema: true,
                browse: "tables"
            }
        }]
        db.sync({sessions: [granted]})
        db.selected = granted.id
    }

    function init() {
        failOnWarning(/.*/)
        navigation.plugins = [{id: "db"}]
        db.clear()
    }

    function cleanup() {
        db.clear()
    }

    /**
     * Окно хранит выборку, поисковую строку и состояние инспектора каждой
     * вкладки. Исчезновение сессии очищает и скрытые страницы с данными.
     */
    function test_tabs() {
        openExample()
        db.tabs.openTable("cache")
        db.tabs.openTable("orders")
        compare(db.tabs.items.length, 1)
        writerStub.received({
            id: "original",
            previewText: "SELECT * FROM cache"
        })
        tryVerify(() => !!monitorStub.sent.length)
        monitorStub.received({
            state: "done",
            result: {rows: [["first"]]}
        })
        db.tabs.needle = "first"
        db.tabs.whereText = "id = 5"
        db.tabs.cell = {
            number: 1,
            column: 0,
            index: 0
        }
        db.tabs.inspecting = true
        db.tabs.scrollY = 44
        db.tabs.openSql(true)
        compare(db.tabs.current, 1)
        compare(db.statement, "SELECT * FROM cache")
        compare(db.result.queryId, "original")
        db.statement = "SELECT 2"
        db.tabs.needle = "other"
        db.tabs.asText = true
        db.tabs.select(0)
        compare(db.tabs.needle, "first")
        compare(db.tabs.whereText, "id = 5")
        compare(db.tabs.cell.number, 1)
        compare(db.tabs.inspecting, true)
        compare(db.tabs.scrollY, 44)
        compare(db.tabs.asText, false)
        db.tabs.openTable("cache")
        compare(db.tabs.current, 0)
        compare(db.tabs.items.length, 2)
        db.tabs.select(1)
        compare(db.tabs.needle, "other")
        compare(db.statement, "SELECT 2")
        compare(db.tabs.asText, true)
        compare(writerStub.sent.length, 1)
        db.tabs.select(-1)
        db.tabs.resume()
        compare(db.tabs.current, 1)
        db.sync({sessions: []})
        compare(db.tabs.items.length, 0)
        compare(db.tabs.current, -1)
        compare(db.tabs.cell, null)
        compare(db.tabs.needle, "")
        compare(db.result, null)
    }

    /**
     * Переход вперёд и возврат назад не должны пропустить строку, когда
     * лимит в байтах обрезал предыдущую страницу до трёх элементов.
     */
    function test_byteLimitedPages() {
        openExample()
        for (const offset of [0, 3, 5, 3]) {
            db.run("data", "cache", {
                offset: offset,
                limit: 100,
                where: "id > 0"
            })
            writerStub.received({
                id: "n" + offset,
                previewText: "SELECT * FROM cache"
            })
            const sent = writerStub.sent.length
            tryVerify(() => monitorStub.sent.length === sent)
            monitorStub.received({
                state: "done",
                result: {
                    rows: [],
                    truncated: true
                }
            })
            compare(db.tabs.offset, offset)
        }
        compare(db.tabs.earlier, [0])
        db.tabs.whereText = "id > 5"
        db.preparePage(db.tabs.whereText, 25, 0)
        compare(writerStub.sent[4].kind, "prepareBrowse")
        compare(writerStub.sent[4].where, "id > 5")
        writerStub.received({error: "invalid"})
        verify(!db.pageRequest)
        compare(db.tabs.condition, "id > 0")
        compare(db.tabs.offset, 3)
    }

    /**
     * Отклонённый фильтр не должен подменять последнюю успешную страницу
     * при отказе на входе, ошибке СУБД и отмене уже принятого запроса.
     */
    function test_filterRetry() {
        openExample()
        db.tabs.openTable("cache")
        writerStub.received({
            id: "original",
            previewText: "SELECT * FROM cache LIMIT 100"
        })
        tryVerify(() => monitorStub.sent.length === 1)
        monitorStub.received({
            state: "done",
            result: {
                fields: ["id"],
                rows: [["21"]]
            }
        })
        db.tabs.whereText = "bad > 10"
        const options = {
            id: db.selected,
            where: db.tabs.whereText,
            limit: 25,
            offset: 0
        }
        for (const reason of ["rejected", "failed", "cancelled"]) {
            db.run("data", "cache", options)
            if (reason === "rejected") {
                writerStub.received({error: "invalid"})
            } else {
                const expected = monitorStub.sent.length + 1
                writerStub.received({
                    id: reason,
                    previewText: "SELECT * FROM cache WHERE (bad > 10)"
                })
                tryVerify(() => monitorStub.sent.length === expected)
                monitorStub.received(reason === "failed" ? {error: "dbQueryFailed"} : {state: "cancelled"})
            }
            compare(db.result.queryId, "original")
            compare(db.tabs.whereText, "bad > 10")
            compare(db.tabs.condition, "")
            compare(db.tabs.limit, 100)
            compare(db.statement, "SELECT * FROM cache LIMIT 100")
            compare(db.previousPage, null)
        }
    }

    /**
     * Старый сервер не объявляет раздельный доступ. Опрос, пришедший
     * до смены прав, не должен разблокировать повторное переключение.
     */
    function test_grantWatch() {
        db.sync({sessions: [granted]})
        verify(!db.scopedGrants)
        db.sync({
            sessions: [granted],
            scopedGrants: true
        })
        verify(db.scopedGrants)
        verify(db.send("scope", {
            id: "session",
            scope: "schema"
        }))
        db.sync({
            sessions: [granted],
            scopedGrants: true
        })
        verify(db.changingAccess)
        writerStub.received({})
        verify(db.changingAccess)
        watcherStub.received({
            sessions: [granted],
            scopedGrants: true
        })
        verify(!db.changingAccess)
    }

    /**
     * Проверка базы использует пароль ровно один раз, туннель проверяется
     * отдельно. Переход между вкладками не меняет выбранный маршрут.
     */
    function test_connectionCheck() {
        db.engines = [{
            id: "mysql",
            label: "MySQL",
            capabilities: {probe: true}
        }]
        const view = createTemporaryObject(login, test)
        const password = findChild(view, "db-password")
        verify(waitForPolish(view.Window.window))
        password.text = "synthetic"
        mouseClick(findChild(view, "db-test-connection"))
        compare(writerStub.sent[0].kind, "testDB")
        compare(writerStub.sent[0].password, "synthetic")
        compare(password.text, "")
        writerStub.received({state: "database"})
        compare(view.checked, "database")
        view.pane.screen = "edit"
        compare(view.checked, "")
        view.sshTab = true
        compare(view.form.via, "direct")
        view.setField("via", "ssh")
        view.sshTab = false
        compare(view.form.via, "ssh")
        view.pane.screen = "connect"
        view.pane.tunnel = "one"
        password.text = "other"
        view.check(true)
        compare(writerStub.sent[1].kind, "testTunnel")
        compare(writerStub.sent[1].tunnel, "one")
        verify(!("password" in writerStub.sent[1]))
        writerStub.received({state: "tunnel"})
        view.pane.tunnel = "two"
        compare(view.checked, "")
        compare(password.text, "")
    }

    /**
     * Перенос профиля в другой одноимённый проект не переносит его живую
     * сессию. Сворачивание затрагивает сессии и профили только своей группы.
     */
    function test_projectGroups() {
        const profile = {
            id: "reports",
            label: "Reports",
            engine: "mysql",
            role: "read",
            projectId: "local"
        }
        const moved = Object.assign({}, profile, {projectId: "other"})
        const live = Object.assign({}, profile, {id: "live", profileId: "reports"})

        db.profiles = [Object.assign({}, profile, {id: "copy"}), moved]
        db.sync({sessions: [live]})
        const view = createTemporaryObject(catalog, test)
        tryVerify(() => !!findChild(view, "db-group-local"))
        const current = findChild(view, "db-group-other")
        const local = findChild(view, "db-group-local")

        verify(current.current)
        compare(current.title, "other · Test")
        compare(local.title, "local · Test")
        compare(current.count, 1)
        compare(local.count, 2)
        compare(findChild(view, "db-entry-0").entry.projectId, "other")
        compare(findChild(view, "db-entry-1").entry.id, "live")
        compare(findChild(view, "db-entry-2").entry.id, "copy")

        mouseClick(local)
        tryVerify(() => local.collapsed)
        verify(findChild(view, "db-entry-0").visible)
        verify(!findChild(view, "db-entry-1").visible)
        verify(!findChild(view, "db-entry-2").visible)
    }

    /**
     * Демо пропускает пароль, поэтому проверяем обычный вход с подставным
     * каналом. Пароль исчезает после Enter и при переходе к правке профиля.
     */
    function test_passwordOnly() {
        db.engines = [{id: "mysql", label: "MySQL", capabilities: {defaultPort: 3306}}]
        const view = createTemporaryObject(login, test)
        const password = findChild(view, "db-password")
        verify(waitForPolish(view.Window.window))
        verify(password.visible)
        compare(password.echoMode, TextInput.Password)
        const fields = ["db-label", "db-user", "db-host", "db-port", "db-name", "db-tunnel"]
        for (const name of fields) {
            verify(!findChild(view, name).visible, name)
        }
        tryVerify(() => password.activeFocus)
        password.text = "sample"
        keyClick(Qt.Key_Return)
        compare(writerStub.sent.length, 1)
        compare(writerStub.sent[0].kind, "open")
        compare(writerStub.sent[0].password, "sample")
        compare(password.text, "")
        writerStub.received({error: "dbFailed"})
        password.text = "another"
        view.pane.screen = "edit"
        compare(password.text, "")
        verify(!password.visible)
        verify(findChild(view, "db-port").visible)
        verify(!findChild(view, "db-port").readOnly)
    }

    /**
     * Подсказка просмотра не подменяет набранную команду и исчезает вместе
     * с сессией. Даже корректная поздняя квитанция не восстанавливает текст.
     */
    function test_previewDraft() {
        db.sync({sessions: [granted]})
        db.selected = granted.id
        db.run("data", "orders")
        writerStub.received({id: "one", previewText: "SELECT * FROM orders LIMIT 100"})
        compare(db.statement, db.preview)
        compare(db.preview, "SELECT * FROM orders LIMIT 100")
        tryVerify(() => monitorStub.sent.length > 0)
        monitorStub.received({state: "done", result: {rows: []}})
        db.statement = "SELECT 42"
        db.run("structure", "orders")
        writerStub.received({id: "two", previewText: "DESCRIBE orders"})
        compare(db.preview, "DESCRIBE orders")
        compare(db.statement, "SELECT 42")
        tryVerify(() => monitorStub.sent.length > 1)
        monitorStub.received({state: "done", result: {rows: []}})
        db.run("data", "orders")
        db.sync({sessions: []})
        writerStub.received({id: "three", previewText: "SELECT * FROM orders LIMIT 100"})
        compare(db.statement, "")
        compare(db.preview, "")
        compare(db.queryId, "")
    }

    // После ручной команды в отдельном окне можно обновить список таблиц.
    // Результат и черновик остаются, повторного запуска команды нет.
    function test_reloadSchema() {
        db.engines = [{
            id: "example",
            capabilities: {
                schema: true,
                browse: "tables"
            }
        }]
        db.sync({sessions: [granted]})
        db.selected = granted.id
        db.mode = "console"
        db.statement = "SELECT 42"
        db.objects = ["orders"]
        db.result = {rows: [["42"]]}

        db.loadSchema()
        compare(writerStub.sent.length, 1)
        compare(writerStub.sent[0].kind, "schema")
        compare(writerStub.sent[0].id, granted.id)
        writerStub.received({objects: ["orders", "payments"]})
        compare(db.objects, ["orders", "payments"])
        compare(db.result.rows, [["42"]])
        compare(db.statement, "SELECT 42")
        compare(writerStub.sent.length, 1)
    }

    // Запрос предыдущей таблицы не подходит для новой, если открыть её
    // не удалось. Ошибка также не должна уничтожать изменённую команду.
    function test_failedBrowse() {
        db.sync({sessions: [granted]})
        db.selected = granted.id
        const preview = "SELECT * FROM orders LIMIT 100"
        for (const draft of [preview, "SELECT 42"]) {
            db.statement = draft
            db.preview = preview
            db.run("data", "other")
            writerStub.received({error: "invalid"})
            compare(db.preview, "")
            compare(db.statement, draft === preview ? "" : draft)
            compare(db.queryId, "")
        }
    }

    /**
     * Изменение адреса без смены id не должно возвращать в прежнюю БД.
     * Даже когда снимок пришёл раньше квитанции входа, связь сохраняется до выхода.
     */
    function test_profileTarget() {
        const profile = {
            id: "local",
            label: "Reports",
            projectId: "example",
            engine: "mysql",
            role: "read",
            via: "direct",
            prod: false,
            host: "db.example.org",
            port: 3306,
            database: "reports",
            user: "reader"
        }
        const session = {
            id: "first",
            profileId: profile.id,
            label: profile.label,
            projectId: profile.projectId,
            engine: profile.engine,
            role: profile.role,
            via: profile.via,
            prod: profile.prod
        }

        db.profiles = [profile]
        verify(db.send("open", {id: profile.id}))
        db.sync({sessions: [session]})
        verify(!db.belongsTo(session, profile))
        writerStub.received({id: session.id})
        verify(db.belongsTo(session, profile))
        const fields = ["id", "host", "port", "user", "database", "projectId", "engine", "via", "role",
            "label", "prod"]

        for (const key of fields) {
            const changed = Object.assign({}, profile)

            changed[key] = "other"
            verify(!db.belongsTo(session, changed), key)
        }

        db.sync({sessions: []})
        verify(!db.belongsTo(session, profile))
    }

    /**
     * Ответы других сессий или чатов не попадают в карточку.
     * Между этапами прежний идентификатор больше не выбирает вопрос.
     */
    function test_responses() {
        const other = Object.assign({}, first, {pid: "other", chatKey: "neighbor"})
        const stale = Object.assign({}, first, {pid: "stale", sessionId: "old"})
        db.refresh()
        watcherStub.received({sessions: [granted], waiting: [other, stale, first]})
        db.requestId = first.pid
        compare(db.waiting.length, 1)
        compare(db.request.pid, first.pid)
        verify(jobs.busy)
        compare(jobs.visible.length, 1)

        const second = Object.assign({}, first, {pid: "second", phase: "release"})
        db.refresh()
        watcherStub.received({sessions: [granted], waiting: [second]})
        verify(!db.request)
        compare(db.waiting[0].phase, "release")
        db.refresh()
        watcherStub.received({sessions: [{id: granted.id, agentAllowed: false}], waiting: [second]})
        compare(db.waiting.length, 0)
        verify(!jobs.busy)
    }

    /**
     * Отсутствие сессии по итогам свежего чтения аннулирует наблюдение.
     * Ответ уже ушедшего запроса не возвращает на экран потерянные данные.
     */
    function test_tunnelLost() {
        db.sync({sessions: [granted]})
        db.selected = granted.id
        db.statement = "SELECT 1"
        db.run("console", db.statement)
        db.run("console", db.statement)
        compare(writerStub.sent.length, 1)
        writerStub.received({id: "query"})
        tryVerify(() => monitorStub.sent.length > 0)
        compare(monitorStub.sent[0].id, "query")
        compare(monitorStub.sent[0].sessionId, granted.id)
        db.sync({sessions: []})
        verify(db.lost)
        compare(db.queryId, "")
        compare(db.selected, "")
        compare(db.statement, "")
        monitorStub.received({state: "done", result: {rows: [["private"]]}})
        verify(!db.result)
        verify(!jobs.busy)
    }

    /**
     * Повторное чтение без изменений сохраняет модель открытого каталога.
     * Два подключения одного профиля различимы до отключения одного из них.
     */
    function test_liveCatalog() {
        const one = Object.assign({}, granted, {profileId: "main"})
        const two = Object.assign({}, one, {id: "other"})
        db.sync({sessions: [one, two]})
        const model = db.sessions
        compare(db.connectionNumber(one), "#1")
        compare(db.connectionNumber(two), "#2")
        db.sync({sessions: [one, two]})
        verify(model === db.sessions)
        db.sync({sessions: [two]})
        compare(db.connectionNumber(two), "")
    }

    /**
     * Сетевую паузу можно переждать, а при потере авторизации или отключении
     * БД сервером необходимо убрать и обычные строки, и содержимое запроса.
     */
    function test_accessLost() {
        for (const reason of ["access", "dbDisabled"]) {
            db.sync({sessions: [granted], waiting: [first]})
            db.selected = granted.id
            db.requestId = first.pid
            db.result = {rows: [["private"]]}
            db.sync({error: "offline"})
            compare(db.watchError, "offline")
            verify(!!db.session)
            verify(!db.request)
            db.sync({sessions: [granted], waiting: [first]})
            compare(db.requestId, "")
            db.sync({error: reason})
            compare(db.watchError, reason)
            verify(!db.session)
            verify(!db.result)
            verify(!db.waiting.length)
            verify(!jobs.busy)
        }
    }

    /**
     * После выключения плагина или перехода на другой порт очищаются
     * и предварительные данные, и отложенные ответы всех трёх каналов.
     */
    function test_disabled() {
        db.sync({sessions: [granted], waiting: [first]})
        db.selected = granted.id
        db.requestId = first.pid
        db.result = {rows: [["sample"]]}
        verify(db.send("targets", {id: granted.id}))
        db.refresh()
        navigation.plugins = []
        writerStub.received({targets: [{chatKey: "chat"}]})
        watcherStub.received({sessions: [granted], waiting: [first]})
        verify(!db.send("grant"))
        verify(!db.session)
        verify(!db.request)
        verify(!db.result)
        verify(!jobs.busy)
    }
}
