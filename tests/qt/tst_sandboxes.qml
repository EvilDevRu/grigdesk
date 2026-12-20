pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/state" as State
import "../../client/ui/modules/sandboxes" as Sandboxes

TestCase {
    id: test
    name: "Sandboxes"
    readonly property var pending: ({
        task: "21",
        profile: "atlas",
        action: "up",
        state: "running",
        index: 2,
        total: 4,
        startedAt: "2026-01-02T03:04:05Z"
    })

    component Queue: QtObject {
        property var sent: []
        signal received(var page)
        function reset() {
            sent = []
        }
        function fetch(request) {
            sent = sent.concat([request])
        }
    }

    Queue { id: overview }
    Queue { id: pipeline }
    Queue { id: watcher }
    Queue { id: writer }
    State.Operations { id: operations }

    QtObject {
        id: navigation
        readonly property var labels: ({
            sandboxes: "Sandbox",
            sandboxManual: "Manual",
            working: "Running",
            sandboxReview: "In review",
            sandboxPipeline: "Pipeline",
            sandboxNoOwner: "Unknown",
            sandboxUp: "Up",
            sandboxWorking: "Working",
            sandboxRun: "Run",
            sandboxDays: "{n}d",
            sandboxHours: "{n}h",
            sandboxMin: "{n}m",
            sandboxSec: "{n}s",
            sandboxUnchecked: "Unchecked",
            sandboxAlive: "Alive",
            sandboxSiteDown: "Site down"
        })
        readonly property var desk: ({
            localMode: true,
            operations: operations,
            readers: {
                sandboxOverview: overview,
                sandboxPipeline: pipeline,
                sandboxWatch: watcher,
                sandboxWrite: writer
            }
        })
    }

    QtObject {
        id: catalog
        property var tasks: [{
            id: "21",
            profile: "atlas",
            title: "From Atlas"
        }]
        function project(id) {
            return {title: id.toUpperCase()}
        }
    }
    Sandboxes.SandboxSession {
        id: session
        nav: navigation
    }
    Sandboxes.SandboxModel {
        id: view
        session: session
        catalog: catalog
    }

    function init() {
        failOnWarning(/.*/)
        session.attach(true)
    }

    /**
     * Закрываем панель до очистки, чтобы тест не запустил следующее чтение.
     * Сбрасываем и выбор, который в окне переживает выгрузку страницы.
     */
    function cleanup() {
        session.attach(false)
        session.clear()
        writer.reset()
        view.reset()
        view.recent = false
        view.selected = ""
    }

    function deliver(rows = [], jobs = [], profiles = []) {
        overview.received({
            overview: {
                sandboxes: rows,
                jobs,
                profiles
            }
        })
    }

    function stand(task, profile = "atlas", owner = "manual") {
        return {
            task,
            profile,
            owner,
            updatedAt: "2025-12-20T03:04:05Z",
            profileBinding: "verified",
            standAlive: true,
            repos: [{
                name: "api",
                path: "/demo/tree",
                branch: "feature/refactor"
            }]
        }
    }

    /**
     * Стенд одновременно может иметь успешную общую пробу и недоступный
     * сайт. Работа другого профиля не меняет ни его имя, ни статус.
     */
    function test_identityAndFilters() {
        const first = stand("21")
        const other = stand("21", "harbor")
        first.feAlive = false
        deliver([other, first, stand("9223372036854775808"), stand("9223372036854775807")], [pending])
        compare(view.stands.map(r => r.task), ["21", "9223372036854775807", "9223372036854775808", "21"])
        compare(view.stands[0].title, "From Atlas")
        verify(view.stands[0].ambiguous)
        compare(view.stands[3].title, "Manual")
        verify(!view.stands[3].job)
        compare(view.availability(first), "Site down")
        compare(view.availability(other), "Alive")
        compare(view.availability({}), "Unchecked")
        view.search = "feature/refactor"
        compare(view.visible.length, 4)
        view.project = "harbor"
        compare(view.visible.length, 1)
        view.filter = "running"
        compare(view.visible.length, 0)
        view.reset()
        view.search = "t21"
        compare(view.visible.length, 2)
    }

    /**
     * Список выделяет недоступный сайт, а карточка сохраняет этап конвейера.
     * Обновление графа не меняет результат пробы фронтенда.
     */
    function test_pipelineWithUnavailableSite() {
        const entry = stand("21", "atlas", "pipeline")
        entry.feAlive = false
        deliver([entry])
        compare(pipeline.sent.length, 1)
        const state = {
            task: "21",
            profile: "atlas",
            status: "running"
        }
        pipeline.received({rows: [state]})
        compare(view.statusText(view.current), "Site down")
        compare(view.pipelineText(view.current), "Running")
        pipeline.received({rows: [Object.assign({}, state, {
            status: "waiting",
            gate: "gate_accept"
        })]})
        compare(view.pipelineText(view.current), "In review")
        compare(view.availability(view.current.entry), "Site down")
    }

    /**
     * Только успешный подъём с проверенным профилем задаёт точный возраст.
     * Прогон, ошибка и старая запись без привязки не обновляют этот отсчёт.
     */
    function test_age() {
        const done = Object.assign({}, pending, {state: "done"})
        const entry = stand("21")
        view.now = Date.parse("2026-01-02T04:04:05Z")
        compare(view.age(view.describe(entry, done, false)).label, "1h")
        const run = Object.assign({}, done, {action: "run"})
        const age = view.age(view.describe(entry, run, false))
        verify(age.old)
        verify(age.label.startsWith("≈ "))
        entry.profileBinding = "inferred"
        compare(view.age(view.describe(entry, done, false)).label, age.label)
        entry.updatedAt = ""
        compare(view.age(view.describe(entry, done, false)).label, "—")
    }

    /**
     * Частые события не отменяют уже идущий запрос. При уходе со страницы
     * продолжаем наблюдать подъём, пока он не станет записью реестра.
     */
    function test_background() {
        compare(overview.sent.length, 1)
        session.refresh()
        session.refresh()
        compare(overview.sent.length, 1)
        deliver([], [pending])
        compare(overview.sent.length, 2)
        compare(view.stands[0].task, "21")
        verify(!view.stands[0].entry)
        verify(operations.busy)
        verify(session.label.includes("2/4"))
        session.attach(false)
        verify(session.needed)
        deliver([stand("21")], [Object.assign({}, pending, {state: "done"})])
        verify(!operations.busy)
        verify(!session.needed)
        compare(watcher.sent.length, 0)
        compare(view.stands.length, 1)
        verify(!!view.stands[0].entry)
    }

    /**
     * Неизвестный результат записи допускает только перечитывание состояния.
     * Сетевой сбой запрещает команды, потеря доступа очищает всё содержимое.
     */
    function test_failureAndReset() {
        deliver([stand("21")])
        session.submit({kind: "run"})
        session.submit({kind: "down"})
        compare(writer.sent.length, 1)
        verify(writer.sent[0].confirmed)
        verify(operations.busy)
        writer.received({error: "sandboxUncertain"})
        compare(writer.sent.length, 1)
        verify(session.fetching)
        overview.received({error: "offline"})
        verify(!session.writable)
        verify(!!session.data)
        session.refresh()
        overview.received({error: "access"})
        verify(!session.data)
        verify(!operations.busy)
        compare(session.entries.length, 0)
        compare(session.pipeline.length, 0)
    }

    /**
     * Пока связь оборвана, разрешаем сменить порт. Восстановление на том же
     * подключении возвращает прогресс без повторного запуска задания.
     */
    function test_reconnect() {
        deliver([], [pending])
        session.attach(false)
        overview.received({error: "offline"})
        verify(!operations.busy)
        verify(session.needed)
        session.refresh()
        deliver([], [pending])
        verify(operations.busy)
        compare(writer.sent.length, 0)
        session.clear()
        verify(!operations.busy)
        compare(session.jobs.length, 0)
    }

    /**
     * После сноса номер остаётся только в истории. Архивный профиль можно
     * выбрать для удаления даже при запрете подъёма нового стенда.
     */
    function test_recentAndProfiles() {
        const down = Object.assign({}, pending, {action: "down", state: "done"})
        deliver([stand("42", "")], [down], [{
            id: "archive",
            canRaise: false,
            canDismantle: true
        }])
        compare(view.stands.length, 1)
        compare(view.stands[0].project, "Unknown")
        compare(view.removable.length, 1)
        compare(view.allowed.length, 0)
        view.recent = true
        compare(view.current.task, "21")
        compare(view.current.job.action, "down")
    }
}
