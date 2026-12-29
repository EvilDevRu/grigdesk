pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/state" as State
import "../../client/ui/modules/routes" as Routes

Item {
    id: screen

    component Channel: QtObject {
        property var last: null
        property int count: 0
        signal received(var page)

        function reset() {
            last = null
        }

        function fetch(request) {
            last = request
            count++
        }
    }

    Channel { id: read }
    Channel { id: write }
    Channel { id: watch }
    State.Operations { id: jobs }
    QtObject {
        id: desk
        property bool connected: true
        readonly property bool localMode: true
        readonly property var catalog: ({projects: [{id: "a"}], project: id => ({title: id})})
        readonly property var readers: ({routeWrite: write, routeWatch: watch})
    }
    QtObject {
        id: agent
        signal sent(string profile, string key)
        signal finished(string profile, var request)
        function clear() {}
    }
    Routes.RouteSession {
        id: session
        registry: jobs
        agent: screen.channel
        desk: screen.connection
    }
    readonly property var connection: desk
    readonly property var channel: agent
    readonly property var strings: ({
        clear: "Стереть",
        routeReadyText: "Стенд {address}",
        routeAddress: "Адрес",
        routeAddressHint: "Ссылка",
        routeCheckPlaceholder: "Проверка",
        routeHowCheck: "Проверки",
        routeHowNote: "По задаче",
        routeAlready: "Готов",
        routeSelf: "Запущу сам",
        routeOther: "Другой",
        routeEnvUnknown: "Не задана",
        routeEnvNone: "Без запуска",
        routeEnvShared: "Внешний",
        routeWithoutStand: "Не нужен",
        routeWithoutStandText: "Проверить без стенда",
        routeManualText: "Запущу сам",
        routeNoEntry: "Без входа",
        routeStartAt: "Начало {stage}",
        routeDecisionAt: "Решение {stage}",
        routeChanged: "Изменился",
        routeOldServer: "Обновите сервер",
        routeWaitForYou: "Человек",
        routeSwitchRoute: "Маршрут {name}",
        routeFailureTests: "Ошибка тестов",
        routeFailed: "Ошибка",
        routeNoDraft: "Нет изменений",
        routeUnknownLaunch: "Ответ не получен",
        routeUnknownSave: "Проверить публикацию",
        routeSaved: "Готово"
    })
    Routes.RouteModel {
        id: view
        labels: screen.strings
        book: dataFeed.book
        environment: dataFeed.environment
    }
    readonly property var projection: view
    readonly property var writer: session
    Routes.RouteFeed {
        id: dataFeed
        host: QtObject {
            readonly property var reader: read
            readonly property var nav: ({desk: screen.connection, labels: screen.strings})
        }
        memory: ({})
        session: screen.writer
        view: screen.projection
    }
    Routes.RouteCheck {
        id: check
        width: 350
        panel: ({view, feed: dataFeed, labels: screen.strings})
    }

    SignalSpy {
        id: clarification
        target: dataFeed
        signalName: "clarified"
    }

    TestCase {
        name: "Routes"
        readonly property var card: ({
            id: "17",
            source: "tracker@a",
            generation: 1,
            groupId: "team"
        })
        readonly property var variants: ({
            profile: "a",
            profiles: ["a", "b"],
            defaultRoute: "main",
            routeSuggestion: {route: "short"},
            catalogHash: "v1",
            expectedLaunch: "stamp",
            routes: ["main", "short"]
        })

        function init() {
            session.clear()
            dataFeed.resetConnection()
            check.choice = ""
            clarification.clear()
            dataFeed.select("a")
        }

        function cleanup() {
            dataFeed.close()
            session.clear()
        }

        function test_remember() {
            compare(session.suggestion(card, variants), "main")
            session.remember(card, variants, "short")
            compare(session.suggestion(card, variants), "short")
            for (const fields of [{generation: 2}, {groupId: "another"}, {source: "tracker@b"}]) {
                compare(session.suggestion(Object.assign({}, card, fields), variants), "main")
            }
            for (const fields of [{catalogHash: "v2"}, {profile: "b"}, {routes: ["main"]}]) {
                compare(session.suggestion(card, Object.assign({}, variants, fields)), "main")
            }
            session.clear()
            compare(session.suggestion(card, variants), "main")
        }

        // Лишь повторное чтение квитанции завершает неподтверждённое сохранение.
        // Подтверждение другого проекта остаётся независимым.
        function test_receipt() {
            const publish = {kind: "publish", profile: "a", draft: "d", review: {revision: 2}}
            verify(session.submit(publish))
            verify(jobs.busy)
            verify(!session.submit(publish))
            write.received({error: "routeUnknownSave", operation: "op"})
            verify(!session.submit(publish))
            compare(dataFeed.receipt.operation, "op")
            dataFeed.select("b")
            verify(!dataFeed.receipt)
            verify(session.submit(Object.assign({}, publish, {profile: "b"})))
            write.received({result: "committed"})
            dataFeed.select("a")
            verify(!session.submit(Object.assign({}, dataFeed.receipt, {operation: "other"})))
            verify(session.submit(dataFeed.receipt))
            compare(write.last.kind, "receipt")
            write.received({result: "committed"})
            verify(!dataFeed.receipt)
            verify(!jobs.busy)
        }

        function test_lostReply() {
            const launch = {kind: "launch", profile: "a", task: card}
            verify(session.submit(launch, {options: variants, choice: "short"}))
            write.received({error: "routeUnknownLaunch"})
            verify(!session.submit(launch))
            compare(session.suggestion(card, variants), "main")
            const another = Object.assign({}, card, {id: "18"})
            verify(session.submit(Object.assign({}, launch, {task: another})))
            write.received({error: "routeUnknownLaunch"})
            verify(session.blocked(card))
            verify(session.blocked(another))
            verify(!session.blocked(Object.assign({}, card, {source: "another"})))
        }

        // После смены версии сервера нельзя оставлять доступным старый каталог.
        // Повторная загрузка восстанавливает работу только по ответу с картой.
        function test_missingMap() {
            const reads = read.count
            const writes = write.count
            const watches = watch.count
            read.received({error: "routeOldServer"})
            compare(dataFeed.error, screen.strings.routeOldServer)
            compare(read.count, reads)
            compare(watch.count, watches)
            verify(!dataFeed.canWrite)

            dataFeed.reload()
            compare(read.last.kind, "list")
            read.received({book: {rows: [{id: "main"}, {id: "short"}]}})
            verify(dataFeed.canWrite)
            verify(dataFeed.watching)
            dataFeed.open("short")
            compare(view.choice, "short")
            compare(read.count, reads + 1)

            dataFeed.reload()
            read.received({error: "routeOldServer"})
            compare(dataFeed.error, screen.strings.routeOldServer)
            verify(!dataFeed.book && !dataFeed.canWrite)
            verify(!dataFeed.watching)
            compare(write.count, writes)
        }

        function test_catalogMismatch() {
            dataFeed.task = card
            dataFeed.select("a", "short")
            compare(read.last.kind, "options")
            read.received({options: variants})
            compare(read.last.catalog, "v1")
            compare(view.choice, "short")
            read.received({book: {rows: [{id: "main"}]}})
            compare(dataFeed.error, screen.strings.routeChanged)
            verify(!dataFeed.canWrite)
            compare(view.choice, "short")
        }

        // Если агент только задал вопрос, остаёмся в том же черновике.
        // Новое чтение не должно переключить человека на опубликованную схему.
        function test_followDraft() {
            const draft = {id: "d", revision: 3}
            const book = {rows: [{id: "main"}], latest: draft, draft}
            dataFeed.changeDraft("d")
            read.received({book})
            agent.finished("a", {before: draft})
            tryVerify(() => !!dataFeed.follow)
            compare(read.last.draft, "d")
            read.received({book})
            compare(dataFeed.draft, "d")
            compare(clarification.count, 1)
            agent.finished("a", {before: draft})
            tryVerify(() => !!dataFeed.follow)
            read.received({book: Object.assign({}, book, {latest: {id: "next", revision: 1}})})
            compare(read.last.draft, "next")
            compare(dataFeed.notice, "")
        }

        // Карточка без опубликованного каталога сразу открывает проект.
        // После публикации читаем условия исходной задачи, запуск не отправляем.
        function test_firstRoute() {
            const writes = write.count
            dataFeed.task = card
            dataFeed.select("a")
            read.received({options: {profile: "a", error: "no_catalog"}})
            compare(read.last.kind, "list")
            compare(read.last.task, null)
            compare(dataFeed.origin.source, card.source)
            read.received({book: {rows: []}})
            dataFeed.changeDraft("d")
            read.received({book: {rows: [{id: "short"}], draft: {id: "d", revision: 1}, review: {}}})
            verify(dataFeed.canWrite)
            dataFeed.publish()
            compare(write.last.kind, "publish")
            write.received({result: "committed"})
            compare(read.last.kind, "options")
            compare(read.last.task.source, card.source)
            compare(read.last.task.id, card.id)
            compare(dataFeed.origin, null)
            read.received({options: variants})
            compare(view.choice, "short")
            compare(read.last.catalog, "v1")
            read.received({book: {rows: [{id: "short"}]}})
            verify(dataFeed.preview)
            compare(write.count, writes + 1)
        }

        function test_environment() {
            compare(check.needed, true)
            check.choice = "none"
            compare(check.instruction, "Проверить без стенда")
            dataFeed.environment = {workspace: "isolated", stand: "none"}
            compare(check.needed, false)
            compare(check.instruction, "")
            dataFeed.book = {rows: [{id: "main", nodes: [{id: "go", browser: true}]}]}
            compare(check.needed, true)
            check.choice = "self"
            compare(check.instruction, "Запущу сам")
            dataFeed.environment = {workspace: "shared", stand: "services"}
            compare(check.needed, false)
            compare(check.instruction, "")
        }

        function test_address() {
            for (const url of ["https://demo.test", "http://localhost:3000/app", "http://[::1]:8080/"]) {
                verify(check.validAddress(url), url)
            }
            for (const url of ["http://", "ftp://server", "https://name@demo.test", "https://demo.test/?id",
                "https://demo.test#ref", "http://localhost:0",
                "http://x:65536", "http://[xx]", "http://a b"]) {
                verify(!check.validAddress(url), url)
            }
        }

        // Вход отличается от первого узла в записи. Показываем реальные связи,
        // оставляя служебные события и остановки в подробностях шага.
        function test_projection() {
            dataFeed.book = {rows: [{
                id: "main",
                entry: "build",
                nodes: [
                    {id: "gate", kind: "human", label: "Приёмка"},
                    {id: "build", kind: "agent", label: "Сборка"}
                ],
                transitions: [
                    {source: "build", channel: "emits", outcome: "event", action: "emits"},
                    {source: "build", channel: "on", outcome: "exhausted",
                        action: "stop", target: "x:stop:human"},
                    {source: "build", channel: "on", outcome: "done", action: "next", target: "gate"}
                ],
                edges: [["build", "gate", "", "plain", "h"], ["gate", "build", "failed", "fail", "arc_up"]]
            }, {id: "short", title: "Быстрый"}]}
            compare(view.node.id, "build")
            compare(view.graph.edges.length, 1)
            compare(view.overview, "Начало Сборка Решение Приёмка")
            compare(view.destination(view.outcomes[0]), "Приёмка")
            compare(view.destination(view.outcomes[1]), "Человек")
            compare(view.outcomes[2].outcome, "event")
            compare(view.condition({channel: "onFailure", outcome: "tests"}), "Ошибка тестов")
            compare(view.destination({action: "escalate", target: "catalog:route:short"}), "Маршрут Быстрый")
            view.choose("gate")
            compare(view.graph.edges.length, 2)
        }

        function test_connection() {
            dataFeed.task = card
            dataFeed.select("a")
            read.received({options: variants})
            read.received({book: {rows: [{id: "main"}]}})
            verify(dataFeed.canWrite)
            watch.received({event: "routes-draft-changed"})
            verify(dataFeed.canWrite)
            watch.received({event: "routes-catalog-changed"})
            verify(!dataFeed.canWrite)
            dataFeed.resetConnection()
            verify(!dataFeed.book && !dataFeed.task && !dataFeed.pending)
            compare(dataFeed.profile, "")
        }

        // PageReader отбрасывает ответ, если поверх него уже поставлен
        // следующий запрос. Пока watch не ответил, подписка не повторяется,
        // а событие во время чтения карты помечает форму после ответа.
        function test_watchQueue() {
            const draft = {id: "d", revision: 1}
            const book = {rows: [{id: "main"}], latest: draft, draft}
            read.received({book})
            const started = watch.count
            compare(watch.last.kind, "watch")
            dataFeed.changeDraft("d")
            read.received({book})
            compare(watch.count, started, "подписка поверх выполняющегося watch")
            watch.received({event: "routes-catalog-changed"})
            verify(dataFeed.stale)
            verify(!dataFeed.canWrite)
            dataFeed.reload()
            verify(!dataFeed.stale)
            verify(dataFeed.busy)
            watch.received({event: "routes-catalog-changed"})
            verify(!dataFeed.stale)
            read.received({book})
            verify(dataFeed.stale, "событие во время чтения не помечено")
            compare(watch.count, started + 1, "подписка возобновлена после ответа")
        }
    }
}
