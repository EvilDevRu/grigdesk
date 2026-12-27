pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/state" as State
import "../../client/ui/modules/db" as Database

TestCase {
    id: test
    name: "Database"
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
        readonly property var desk: ({localMode: true})
        readonly property var labels: ({db: "DB", dbDecision: "Review"})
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

    function init() {
        failOnWarning(/.*/)
        navigation.plugins = [{id: "db"}]
        db.clear()
    }

    function cleanup() {
        db.clear()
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
