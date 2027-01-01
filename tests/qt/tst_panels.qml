pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/state" as State
import "../../client/ui/shell" as Shell
import "../../client/ui/modules/board" as Board
import "../../client/ui/modules/routes" as Routes
import "../../client/ui/modules/sandboxes" as Sandboxes
import "../../client/ui/theme"

Item {
    id: screen
    width: 800
    height: 480

    component Channel: QtObject {
        property var last: null
        signal received(var page)
        signal requested(var query)
        function reset() {
            last = null
        }
        function fetch(request) {
            last = request
            requested(request)
        }
    }
    Channel { id: channel }
    Channel { id: branch }
    Channel { id: second }
    Channel { id: detail }
    Channel { id: extra }
    Channel { id: groups }
    Channel { id: write }
    Channel { id: summary }
    Channel { id: watcher }
    Channel { id: runs }
    Channel { id: runWatch }
    Channel { id: routeOptions }
    Channel { id: routeWrite }
    Routes.RouteSession {
        id: routes
        registry: jobs
        desk: navigation.desk
        agent: QtObject {
            signal sent(string profile, string key)
            signal finished(string profile, var request)
            function clear() {}
        }
    }
    readonly property var routeSession: routes
    State.Operations { id: jobs }
    Board.BoardWriter {
        id: writer
        registry: jobs
        reader: write
    }
    Board.BoardTimers {
        id: timers
        board: panel.board
        reader: summary
        watcher: watcher
        writer: writer
        port: 1
        active: true
    }
    State.TaskRuns {
        id: windowRuns
        reader: runs
        watcher: runWatch
        port: 1
        pipeline: null
        bySource: !!panel.board?.feed.needsRuns
        active: navigation.desk.canRefresh && bySource
    }
    Channel { id: sandboxOverview }
    Channel { id: sandboxPipeline }
    Channel { id: sandboxRepos }
    Channel { id: sandboxWatch }
    Channel { id: sandboxWrite }
    Sandboxes.SandboxSession {
        id: sandboxSession
        nav: navigation
    }
    State.AppEvents {
        id: bus
        onConnectionChanged: sandboxSession.clear()
    }
    State.Catalog {
        id: directory
        reader: channel
        workspaceReader: Channel {}
    }
    State.WorkspaceContext {
        id: contextInfo
        catalog: directory
        project: ""
        writing: false
        canStartChat: true
        newChatStatus: ""
        excerpts: () => []
    }
    Shell.Navigation {
        id: navigation
        unread: 0
        sections: [
            {id: "chats"},
            {id: "board", view: "board/BoardPage.qml"},
            {id: "sandboxes", view: "sandboxes/SandboxesPage.qml"}
        ]
        desk: QtObject {
            readonly property var labels: new Proxy({
                clear: "x", reload: "refresh", close: "close", searchRows: "search",
                detach: "detach", expandDock: "expand", panelBack: "back",
                boardStart: "Запустить таймер",
                boardPause: "Пауза",
                boardTimerUnknown: "Состояние таймера неизвестно",
                boardTracked: "Учтено",
                boardSession: "Сессия",
                boardDiscuss: "Обсудить с агентом",
                boardLaunch: "На конвейер",
                routeToPipeline: "Открыть конвейер",
                routeToCatalog: "Открыть маршруты",
                routeUnavailable: "Не удалось получить данные маршрута",
                boardAll: "Все роли",
                boardShortMine: "Мои",
                boardControl: "Контроль",
                boardMore: "Ещё",
                boardFresh: "Новые",
                noRows: "empty", copy: "copy", loading: "loading", project: "project",
                noMatch: "none", board: "board", sandboxes: "sandboxes"
            }, {get: (values, key) => values[key] || String(key)})
            readonly property bool dialogOpen: !!panel.dialog
            readonly property var boardWriter: writer
            readonly property var taskRuns: windowRuns
            readonly property var routes: screen.routeSession
            readonly property bool connected: true
            readonly property var sandboxes: sandboxSession
            readonly property var operations: jobs
            readonly property var appearance: ({
                leftOrder: [], rightOrder: [], leftHidden: [], rightHidden: []
            })
            readonly property var readers: ({
                section: channel,
                navigation: menuChannel,
                boardFirst: branch,
                boardSecond: second,
                boardWatch: menuChannel,
                routeOptions: routeOptions,
                routeWrite: routeWrite,
                boardDetail: detail,
                boardExtra: extra,
                boardGroups: groups,
                sandboxOverview: sandboxOverview,
                sandboxPipeline: sandboxPipeline,
                sandboxRepos: sandboxRepos,
                sandboxWatch: sandboxWatch,
                sandboxWrite: sandboxWrite
            })
            readonly property var catalog: directory
            readonly property int logicalWidth: screen.width
            property bool localMode: false
            property bool canRefresh: true
            readonly property bool focusMode: false
        }
    }
    Channel { id: menuChannel }
    Shell.SectionHost {
        id: panel
        anchors.fill: parent
        dock: false
        nav: navigation
        events: bus
        context: contextInfo
    }
    TestCase {
        name: "SectionHost"
        when: windowShown
        SignalSpy {
            id: writes
            target: write
            signalName: "requested"
        }
        SignalSpy {
            id: discussions
            target: bus
            signalName: "compose"
        }

        /**
         * Ответ приходит после создания представления. Сначала отдаём адрес
         * одной доски, затем её задачи с подтверждённым владельцем.
         */
        function deliver(rows) {
            compare(channel.last.kind, "catalog")
            channel.received({rows: [{id: "a", name: "Alpha", generation: 1}]})
            compare(branch.last.driver, "a")
            branch.received({source: "a@1", rows, capabilities: {}})
        }

        // Между сценариями выгружаем страницу и возвращаем деморежим.
        // Ожидающие чтения старого подключения не должны влиять на следующий тест.
        function cleanup() {
            screen.width = 800
            screen.height = 480
            navigation.home()
            Skin.appearance = Skin.options.defaults
            Skin.touch = Qt.platform.os === "android"
            navigation.desk.localMode = false
            navigation.desk.canRefresh = true
            bus.connectionChanged()
            detail.reset()
            routeOptions.reset()
            discussions.clear()
            directory.projects = []
            routes.clear()
            write.reset()
            sandboxWrite.reset()
            sandboxRepos.reset()
        }

        /**
         * Явный выбор архивного профиля допустим для сноса. Смена владельца
         * в открытом подтверждении блокирует отправку даже с выбранным профилем.
         */
        function test_sandboxConfirmation() {
            failOnWarning(/.*/)
            screen.width = 1140
            navigation.section = "sandboxes"
            const page = findChild(panel, "sandboxesPage")
            const old = {
                task: "1",
                profile: "",
                owner: "manual",
                removable: false,
                removableReason: "unknown_owner",
                revision: "v1",
                repos: [],
                actions: []
            }
            const profiles = [{
                id: "archive",
                canRaise: false,
                canDismantle: true
            }]
            const deliverStand = row => sandboxOverview.received({
                overview: {
                    profiles,
                    sandboxes: [row],
                    jobs: []
                }
            })

            compare(sandboxOverview.last.kind, "overview")
            deliverStand(old)
            verify(!findChild(panel, "sandbox-new").enabled)
            const form = page.form
            form.removeStand(page.view.current, true)
            tryVerify(() => form.visible)
            verify(!form.valid)
            compare(form.profile, "")
            form.profile = "archive"
            verify(form.valid)
            page.session.refresh()
            deliverStand(Object.assign({}, old, {
                profile: "atlas",
                revision: "v2"
            }))
            verify(!form.valid)
            form.send()
            compare(sandboxWrite.last, null)
            form.close()
        }

        /**
         * Причина блокировки приходит с записью стенда. Журнал другого
         * профиля не должен менять пояснение у замка.
         */
        function test_sandboxRemovalLock() {
            failOnWarning(/.*/)
            screen.width = 1140
            navigation.section = "sandboxes"
            const page = findChild(panel, "sandboxesPage")
            sandboxOverview.received({
                overview: {
                    profiles: [{id: "a", canDismantle: true}],
                    sandboxes: [{
                        task: "1",
                        profile: "a",
                        owner: "manual",
                        removable: false,
                        removableReason: "job_running",
                        repos: [],
                        actions: []
                    }],
                    jobs: [{
                        task: "1",
                        profile: "z",
                        action: "run",
                        state: "running",
                        startedAt: "2026-01-01T10:00:00Z"
                    }]
                }
            })

            tryVerify(() => page.view.current?.entry?.profile === "a")
            compare(page.view.current.job, null)
            compare(page.view.current.running, false)
            const lock = findChild(page, "sandbox-removal-lock")
            verify(lock?.visible)
            compare(lock.text, navigation.desk.labels.sandboxBusy)
        }

        /**
         * Длинный список песочниц восстанавливает фильтр и позицию.
         * Канал обзора не меняет запрос доски при переходе между экранами.
         */
        function test_sandboxRestore() {
            failOnWarning(/.*/)
            const rows = Array.from({length: 40}, (_, index) => ({
                task: String(index + 1),
                profile: "atlas",
                owner: "manual",
                removable: true,
                repos: [],
                actions: []
            }))
            const deliver = stands => sandboxOverview.received({
                overview: {
                    profiles: [],
                    sandboxes: stands,
                    jobs: []
                }
            })
            navigation.section = "sandboxes"
            deliver(rows)
            findChild(panel, "section-search").text = "atlas"
            const list = findChild(panel, "section-list")
            tryCompare(list, "count", rows.length)
            tryVerify(() => list.contentHeight >= list.height + 600)
            waitForRendering(list)
            list.contentY = list.originY + 520
            waitForRendering(list)
            const first = list.indexAt(10, list.contentY)
            verify(first > 0)
            const delta = list.contentY - list.itemAtIndex(first).y

            navigation.section = "board"
            compare(panel.memories.get("sandboxes").anchor.offset, delta)
            compare(channel.last.module, "board")
            compare(sandboxOverview.last, null)
            navigation.section = "sandboxes"
            compare(findChild(panel, "section-search").text, "atlas")
            const added = Object.assign({}, rows[0], {
                profile: "a",
                task: "100",
                repos: [{name: "atlas"}]
            })
            deliver([added].concat(rows))
            const restored = findChild(panel, "section-list")
            tryVerify(() => restored.indexAt(10, restored.contentY) === first + 1)
            compare(restored.contentY - restored.itemAtIndex(first + 1).y, delta)
            waitForRendering(restored)
        }

        // Номер и проект намеренно совпадают у всех источников.
        // По ключу и заголовку можно отличить ответ нужного подключения.
        function dataFor(owner, kind = "todo") {
            return {
                source: owner + "@1", capabilities: {create: true, comments: true, complete: true},
                personal: {favorites: {revision: 0, ids: {}}},
                rows: [{id: "7", title: owner + " семь", key: owner + "-123", project: "Каталог",
                    groupId: "1", status: "Open", kind, roles: ["mine", "observer"], responsible: "Алёна",
                    created: "", deadline: "", timerKnown: true, elapsed: 0}]
            }
        }

        // Для трёх подключений у страницы есть две очереди. Третья доска
        // получает освободившийся канал, даже если первая ещё загружается.
        function drivers(generation = 1) {
            channel.received({rows: [
                {id: "a", name: "Alpha", generation},
                {id: "b", name: "Beta", generation: 1},
                {id: "c", name: "Gamma", generation: 1}
            ], default: "a"})
        }

        // Статус трекера не меняется при переходе от накопленного времени
        // к текущей сессии. Неизвестное состояние не разрешает запуск.
        function test_taskTimer_data() {
            return [
                {
                    tag: "paused",
                    width: 1400
                },
                {
                    tag: "phone",
                    width: 320
                },
                {
                    tag: "running",
                    width: 320,
                    running: true
                },
                {
                    tag: "unknown",
                    width: 320,
                    unknown: true
                }
            ]
        }

        // Проверяем реальную раскладку карточки, включая узкий экран.
        // Время свыше суток должно помещаться рядом с действием или над ним.
        function test_taskTimer(data) {
            failOnWarning(/.*/)
            screen.width = data.width
            navigation.section = "board"

            const page = panel.board
            const snapshot = dataFor("a", "in_progress")
            const task = snapshot.rows[0]
            const driver = {
                id: "a",
                name: "Alpha",
                generation: 1
            }

            snapshot.capabilities.timer = true
            task.status = data.running || data.unknown ? "В работе" : "В работе (таймер не идёт)"
            task.elapsed = 292154
            task.timerKnown = !data.unknown
            task.running = !!data.running
            task.started = data.running ? Math.floor(page.now / 1000) - 60 : 0
            channel.received({rows: [driver]})
            branch.received(snapshot)

            if (data.width > 1000) {
                tryVerify(() => !!findChild(page, "board-row-status"))
                const status = findChild(page, "board-row-status")

                tryVerify(() => !!status && status.visible && !status.truncated)
            }

            page.openTask(page.view.rows[0])
            detail.received({
                task,
                capabilities: snapshot.capabilities
            })

            const action = findChild(page, "board-timer")
            const label = findChild(page, "board-time-label")
            const value = findChild(page, "board-time-value")

            tryVerify(() => value.visible && value.width > 0 && !value.truncated)
            compare(action.visible, !data.unknown)
            compare(findChild(page, "board-stop").visible, !!data.running)
            compare(label.visible, !data.unknown)

            if (data.unknown) {
                compare(value.text, page.labels.boardTimerUnknown)

                return
            }

            compare(label.text, data.running ? "Сессия" : "Учтено")
            compare(action.text, data.running ? page.labels.boardPause : "Запустить таймер")

            if (data.running) {
                verify(value.text.startsWith("00:01:"))
            } else {
                compare(value.text, "81:09:14")
            }
        }

        // У разных досок один номер. Пока меняется попытка, не сбрасываем
        // строку, не перезапрашиваем трекер и не переносим чужие метки.
        function test_taskActivity() {
            failOnWarning(/.*/)
            screen.width = 1100
            navigation.desk.localMode = true
            navigation.section = "board"

            const page = panel.board
            const first = dataFor("a")
            const secondBoard = dataFor("b")

            first.capabilities.timer = true
            first.rows[0].running = true
            first.rows[0].elapsed = 3723
            secondBoard.capabilities.timer = true
            secondBoard.rows[0].running = true
            secondBoard.rows[0].timerKnown = false
            drivers()
            compare(runs.last, null)
            branch.received(first)
            second.received(secondBoard)
            branch.received(dataFor("c"))
            compare(runs.last.module, "pipeline")
            compare(runs.last.kind, "activity")
            compare(runWatch.last.kind, "watch")

            const running = {
                group: "running",
                state: "running",
                stage: "TESTS"
            }

            runs.received({activity: {
                "a@1:7": running,
                "b@2:7": running
            }})

            tryVerify(() => !!findChild(page, "section-row-0"))
            const row = findChild(page, "section-row-0")
            const elapsed = () => findChild(page, "board-elapsed-a-7")
            const stage = () => findChild(page, "board-run-a-7")

            tryVerify(() => !!stage()?.visible && !!elapsed()?.visible)
            compare(elapsed().text, "01:02:03")
            verify(stage().text.includes("pipeTests"))
            verify(!findChild(page, "board-run-b-7"))
            verify(!findChild(page, "board-elapsed-b-7"))

            const waiting = {
                group: "waiting",
                state: "waiting",
                stage: "GATE_ACCEPT"
            }

            runs.reset()
            channel.reset()
            runWatch.received({})
            compare(runs.last.kind, "activity")
            compare(channel.last, null)
            runs.received({activity: {"a@1:7": waiting}})
            compare(findChild(page, "section-row-0"), row)
            tryVerify(() => stage().text.includes("pipeWait"))
            verify(row.Accessible.name.includes("pipeAcceptGate"))
            page.openTask(page.view.rows[0])

            const overview = findChild(page, "board-overview")

            tryVerify(() => !!overview?.run?.detail.includes("pipeAcceptGate"))
            runWatch.received({})
            runs.received({error: "offline"})
            verify(!overview.run)
            verify(!stage()?.visible)
            verify(elapsed().visible)

            navigation.desk.canRefresh = false
            compare(runWatch.last, null)
            compare(runs.last, null)
            navigation.desk.canRefresh = true
            compare(runWatch.last.kind, "watch")
            compare(runs.last.kind, "activity")
            navigation.home()
            compare(runWatch.last, null)
            compare(runs.last, null)
        }

        // Проверяем ширину на границе таблицы и в узкой карточке.
        // Длинная подпись уступает место времени и не меняет счётчик сессии.
        function test_taskActivityWidth() {
            failOnWarning(/.*/)
            screen.width = 680
            navigation.desk.localMode = true
            navigation.section = "board"

            const page = panel.board
            const data = dataFor("a", "running")
            const task = data.rows[0]

            task.project = "Очень длинное название проекта ".repeat(5)
            task.key = "LONG-PROJECT-123456789"
            task.running = true
            task.started = 100
            data.capabilities.timer = true
            page.now = 90100000
            channel.received({rows: [{
                id: "a",
                name: "Длинное название трекера",
                generation: 1
            }]})
            branch.received(data)
            runs.received({activity: {"a@1:7": {
                group: "running",
                state: "running",
                stage: "CUSTOM_STAGE_WITH_LONG_TITLE"
            }}})
            waitForRendering(page)

            const row = findChild(page, "section-row-0")
            const elapsed = findChild(row, "board-elapsed-a-7")
            const stage = findChild(row, "board-run-a-7")

            tryVerify(() => elapsed.width > 0 && stage.width > 0)
            compare(elapsed.text, "25:00:00")
            verify(!elapsed.truncated)
            verify(stage.mapToItem(row, stage.width, 0).x <= row.width - row.trailing)
            page.now += 1000
            compare(elapsed.text, "25:00:01")

            screen.width = 320
            tryVerify(() => row.compact && !elapsed.truncated)
            page.view.kanban = true
            tryVerify(() => !!findChild(page, "board-card-a-7")?.visible)

            const card = findChild(page, "board-card-a-7")

            tryVerify(() => !!findChild(card, "board-elapsed-a-7")?.visible)
            verify(!findChild(card, "board-elapsed-a-7").truncated)
            verify(findChild(card, "board-run-a-7").visible)
            page.showTimers(null)
            tryVerify(() => !!findChild(page, "board-pause-a-7")?.visible)
            verify(!findChild(page, "board-elapsed-a-7")?.visible)
            verify(findChild(page, "board-run-a-7").visible)
        }

        // Одно чтение доски заменяет сводку. Неизвестный ответ от трекера
        // без таймеров не блокирует команду для проверенного владельца.
        function test_timerProjection() {
            failOnWarning(/.*/)
            navigation.section = "board"
            const page = panel.board
            const active = dataFor("b")
            active.capabilities.timer = true
            active.rows[0].running = true
            drivers()
            second.received(active)
            compare(summary.last, null)
            verify(!timers.writable)
            second.received({error: "offline"})
            branch.received(dataFor("a"))
            verify(timers.writable)
            compare(timers.single.driver, "b")
            compare(timers.single.source, "b@1")

            page.view.selection = ["a"]
            page.view.kanban = true
            page.view.search = "скрыть"
            page.view.role = "observer"
            page.view.favorites = true
            compare(page.view.rows.length, 0)
            page.showTimers(null)
            compare(page.view.rows.length, 1)
            compare(page.view.rows[0].uid, "b@1:7")
            verify(!page.view.kanban)
            page.showTimers(timers.single)
            compare(page.view.selected.uid, "b@1:7")
            verify(page.goBack())
            verify(page.view.timersOnly)
            verify(page.goBack())
            compare(page.view.rows.length, 0)
            verify(page.view.kanban)
            verify(page.view.favorites)
            compare(page.view.search, "скрыть")
            compare(page.view.role, "observer")
            compare(page.view.selection, ["a"])

            watcher.received({changed: true})
            verify(!timers.task)
            verify(!timers.toggle())
            compare(channel.last.kind, "catalog")
            compare(summary.last, null)
            navigation.home()
            compare(summary.last.kind, "timers")
        }

        // Одинаковый номер у двух трекеров даёт две отдельные строки.
        // Проверяем адрес команды и отсутствие второго запроса после отказа.
        function test_timerAddresses() {
            failOnWarning(/.*/)
            navigation.section = "board"
            const page = panel.board
            const first = dataFor("a")
            const other = dataFor("b")
            first.capabilities.timer = true
            first.rows[0].running = true
            other.capabilities.timer = true
            other.rows[0].running = true
            other.rows[0].roles = []
            drivers()
            branch.received(first)
            second.received(other)
            branch.received(dataFor("c"))
            compare(page.view.rows.length, 2)
            compare(timers.rows.length, 2)
            verify(!timers.toggle())
            page.showTimers(null)
            compare(page.view.rows.length, 2)
            tryVerify(() => !!findChild(page, "board-pause-b-7")?.visible)
            const before = writes.count
            mouseClick(findChild(page, "board-pause-b-7"))
            compare(write.last.driver, "b")
            compare(write.last.source, "b@1")
            compare(write.last.id, "7")
            compare(write.last.kind, "pause")
            write.received({error: "boardUnconfirmed"})
            compare(branch.last.driver, "b")
            branch.received(dataFor("b"))
            compare(writes.count, before + 1)
            compare(page.view.rows.length, 1)
            compare(timers.single.driver, "a")
            verify(!timers.paused)
        }

        // Пока окно ждёт ответа на паузу, пользователь может открыть задачу.
        // Доска начнёт чтение после команды и должна сохранить цель перехода.
        function test_timerWhileWriting() {
            failOnWarning(/.*/)
            const target = {
                id: "7",
                driver: "a",
                source: "a@1",
                generation: 1,
                title: "Задача"
            }
            summary.received({rows: [target]})
            verify(timers.toggle())
            navigation.section = "board"
            const page = panel.board
            verify(page.feed.deferred)
            page.showTimers(target)
            compare(page.failure, "")
            write.received({changed: true})
            channel.received({rows: [{id: "a", name: "Alpha", generation: 1}]})
            const data = dataFor("a")
            data.capabilities.timer = true
            branch.received(data)
            compare(page.view.selected.uid, "a@1:7")
            compare(detail.last.id, "7")
            compare(detail.last.source, "a@1")
        }

        // Совпадения номера задачи и id драйвера недостаточно. Ждём нужный
        // источник и не раскрываем соседнюю карточку при смене поколения.
        function test_timerOwner() {
            failOnWarning(/.*/)
            navigation.section = "board"
            const page = panel.board
            page.showTimers({id: "7", driver: "a", source: "a@1", generation: 1})
            drivers(2)
            branch.received(dataFor("a"))
            second.received(dataFor("b"))
            branch.received(dataFor("c"))
            compare(page.view.selected, null)
            compare(page.failure, page.labels.boardExpired)
            compare(detail.last, null)
        }

        /**
         * При нескольких проектах схема запуска может относиться к другой задаче.
         * Для чата берём только явный выбор сервера и точный адрес открытой доски.
         */
        function test_discussionProject() {
            failOnWarning(/.*/)
            screen.width = 1140
            navigation.section = "board"
            const page = panel.board
            const alpha = {id: "alpha", repos: [{key: "app"}]}
            const beta = {id: "beta", repos: [{key: "web"}]}
            directory.projects = [alpha, beta]
            const data = dataFor("a")
            drivers()
            branch.received(data)
            page.openTask(page.view.rows[0])
            detail.received({task: data.rows[0], capabilities: data.capabilities})
            tryVerify(() => !!routeOptions.last)
            const button = findChild(page, "board-discuss")
            tryVerify(() => button.visible && button.enabled)
            const options = {task: "7", source: "a@1", defaultRoute: "main", profile: "beta"}
            routeOptions.received({options})
            button.clicked()
            compare(discussions.count, 1)
            const first = discussions.signalArguments[0][0]
            compare(first.project, "")
            compare(first.boardTask, {source: "a@1", id: "7", generation: 1})
            routeOptions.received({options: Object.assign({}, options, {chatDefault: true})})
            button.clicked()
            compare(discussions.count, 2)
            compare(discussions.signalArguments[1][0].project, "beta")
            directory.projects = [alpha, {id: "beta", repos: []}]
            button.clicked()
            compare(discussions.signalArguments[2][0].project, "")
            directory.projects = [{id: "alpha", archivedAt: 1, repos: alpha.repos}, beta]
            routeOptions.received({options})
            button.clicked()
            compare(discussions.signalArguments[3][0].project, "beta")
            compare(write.last, null)
        }

        /**
         * Сбой одной ветки не должен уничтожить вторую или сменить владельца
         * карточки с тем же номером. Повтор загружает только выбранный источник.
         */
        function test_branches() {
            failOnWarning(/.*/)
            navigation.section = "board"
            const page = findChild(panel, "boardPage")
            const view = page.view
            drivers()
            compare(branch.last.driver, "a")
            compare(second.last.driver, "b")
            second.received(dataFor("b", "declined"))
            compare(view.rows.length, 1)
            compare(second.last.driver, "c")
            second.received({error: "offline"})
            branch.received(dataFor("a"))
            compare(view.rows.length, 2)
            compare(view.columns.length, 5)
            compare(view.counts.observer, 2)
            verify(view.canFilterFavorites)
            verify(!view.canFilterFresh)
            view.fresh = true
            verify(view.canFilterFresh)
            view.fresh = false
            compare(view.choices.length, 3)
            verify(view.choices[1].id !== view.choices[2].id)
            view.selection = ["b"]
            view.kanban = true
            page.findStand("7")
            compare(view.rows.length, 2)
            verify(!view.kanban)
            verify(!view.selected)
            page.findStand("123")
            compare(view.rows.length, 0)
            view.search = "алена #7 a-123"
            compare(view.rows.length, 1)
            compare(view.rows[0].driver.id, "a")
            page.openTask(view.rows[0])
            compare(detail.last.source, "a@1")
            detail.received({task: dataFor("a").rows[0], capabilities: {complete: true}})
            tryVerify(() => !!routeOptions.last)
            compare(routeOptions.last.task.source, "a@1")
            const hint = findChild(page, "task-route-preview")
            verify(hint)
            routeOptions.received({options: {task: "7", source: "b@1", defaultRoute: "other"}})
            verify(!hint.visible)
            routeOptions.received({options: {task: "7", source: "a@1", defaultRoute: "main"}})
            tryVerify(() => hint.visible && hint.enabled)
            verify(page.writable(view.selected))
            page.feed.retry("a")
            compare(branch.last.driver, "a")
            branch.received({error: "offline"})
            compare(view.selected.uid, "a@1:7")
            verify(!page.writable(view.selected))
            verify(!page.act(view.selected, "complete"))
            compare(write.last, null)
            view.search = ""
            compare(view.rows.length, 2)
            verify(page.writable(view.rows[1]))
            page.feed.refresh()
            drivers(2)
            compare(view.selected, null)
            compare(view.rows.length, 1)
            branch.received({error: "offline"})
            second.received(dataFor("b"))
            branch.received({error: "offline"})
            compare(view.rows.length, 1)
            compare(view.rows[0].driver.id, "b")
            view.toggleSource("b")
            compare(view.rows.length, 0)
            view.toggleSource("c")
            view.toggleSource("a")
            compare(view.selection.length, 0)
            compare(view.rows.length, 0)
        }

        /**
         * Запись переживает уход со страницы. Очередь не принимает повтор,
         * а вернувшийся раздел запрашивает актуальный снимок по её завершении.
         */
        function test_writeAndLeave() {
            failOnWarning(/.*/)
            navigation.section = "board"
            channel.received({rows: [{id: "a", name: "Alpha", generation: 1}]})
            branch.received(dataFor("a"))
            const page = findChild(panel, "boardPage")
            const row = page.view.rows[0]
            verify(page.act(row, "favorite", {value: true}))
            verify(!page.act(row, "favorite", {value: false}))
            compare(write.last.source, "a@1")
            verify(jobs.busy)
            navigation.section = "sandboxes"
            verify(jobs.busy)
            navigation.section = "board"
            compare(channel.last, null)
            write.received({personal: {favorites: {revision: 2, ids: {"7": true}}}})
            verify(!jobs.busy)
            compare(channel.last.kind, "catalog")
            channel.received({rows: []})
            const resumed = findChild(panel, "boardPage")
            compare(resumed.view.rows.length, 0)
            compare(resumed.feed.error, "")
        }

        /**
         * Звезда внутри делегата списка должна отправить одну команду
         * правильной доске. Сама карточка при этом не открывается.
         */
        function test_starInDelegate() {
            failOnWarning(/.*/)
            navigation.section = "board"
            const page = findChild(panel, "boardPage")

            drivers()
            branch.received(dataFor("a"))
            branch.received(dataFor("c"))
            second.received(dataFor("b"))

            tryVerify(() => !!findChild(panel, "board-star-b-7")?.visible)
            const button = findChild(panel, "board-star-b-7")
            verify(button.enabled, "Звезда в строке недоступна")
            mouseClick(button)
            compare(write.last?.kind, "favorite")
            compare(write.last.source, "b@1")
            compare(page.view.selected, null)
            write.received({personal: {favorites: {revision: 2, ids: {"7": true}}}})

            verify(page.view.rows[1].favorite)
            verify(!page.view.rows[0].favorite)
            verify(!page.view.rows[2].favorite)
        }

        /**
         * Ответ об отправке приходит уже в соседнем разделе. Возвращаемся
         * к тому же номеру, чтобы проверить отсутствие повторной отправки.
         */
        function test_commentDraft() {
            failOnWarning(/.*/)
            navigation.section = "board"
            deliver(dataFor("a").rows)
            const page = findChild(panel, "boardPage")
            const row = page.view.rows[0]
            page.drafts.set(row.uid, "reply")
            verify(page.act(row, "comment", {text: "reply"}))
            navigation.section = "sandboxes"
            write.received({error: "boardUnconfirmed"})

            navigation.section = "board"
            deliver(dataFor("a").rows)
            const resumed = findChild(panel, "boardPage")
            compare(resumed.drafts.get("a@1:7"), "reply")
            verify(resumed.act(resumed.view.rows[0], "comment", {text: "reply"}))
            navigation.home()
            write.received({changed: true})

            navigation.section = "board"
            deliver(dataFor("a").rows)
            verify(!findChild(panel, "boardPage").drafts.has("a@1:7"))
        }

        // Если результат отметки неизвестен, перечитываем ветку и карточку.
        // Даже со старой личной ревизией карточка не отправляет отметку снова.
        function test_seenUnconfirmed() {
            failOnWarning(/.*/)
            navigation.section = "board"
            const data = dataFor("a")
            data.personal.seen = {revision: 0, ids: {}}
            channel.received({rows: [{id: "a", name: "Alpha", generation: 1}]})
            branch.received(data)
            const page = findChild(panel, "boardPage")
            writes.clear()
            page.openTask(page.view.rows[0])
            compare(detail.last.kind, "detail")
            detail.received({task: data.rows[0], capabilities: data.capabilities})
            compare(writes.count, 1)
            compare(write.last.kind, "seen")

            branch.reset()
            detail.reset()
            write.received({error: "boardUnconfirmed"})
            compare(page.failure, page.labels.boardUnconfirmed)
            compare(branch.last.driver, "a")
            branch.received(data)
            compare(detail.last.kind, "detail")
            verify(page.view.selected.fresh)
            detail.received({task: data.rows[0], capabilities: data.capabilities})
            compare(writes.count, 1)
            verify(!writer.running)
        }

        // При переходе на обзор редактор уничтожается. Ответ сервера должен
        // убрать отправленный текст из черновика и из вновь открытого поля.
        function test_commentConfirmedOnOverview() {
            failOnWarning(/.*/)
            navigation.section = "board"
            const data = dataFor("a")
            channel.received({rows: [{id: "a", name: "Alpha", generation: 1}]})
            branch.received(data)
            const page = findChild(panel, "boardPage")
            const row = page.view.rows[0]
            page.openTask(row)
            detail.received({task: data.rows[0], capabilities: data.capabilities})

            mouseClick(findChild(panel, "board-tab-comments"))
            compare(extra.last.kind, "comments")
            extra.received({rows: []})
            const editor = findChild(panel, "board-comment-text")
            const send = findChild(panel, "board-send-comment")
            editor.text = "Ответ"
            verify(send.enabled)
            mouseClick(send)
            compare(write.last.kind, "comment")
            verify(!findChild(panel, "board-tab-analysis"))
            mouseClick(findChild(panel, "board-tab-overview"))
            write.received({changed: true})
            branch.received(data)
            detail.received({task: data.rows[0], capabilities: data.capabilities})
            extra.received({})

            mouseClick(findChild(panel, "board-tab-comments"))
            compare(extra.last.kind, "comments")
            extra.received({rows: [{text: "Ответ"}]})
            compare(findChild(panel, "board-comment-text").text, "")
            verify(!findChild(panel, "board-send-comment").enabled)
            verify(!page.drafts.has(row.uid))
        }

        /**
         * Одинаковые номера проекта при смене учётной записи не означают
         * тот же фильтр. Нельзя ни выводить внутренний ключ, ни терять строки.
         */
        function test_projectChange() {
            failOnWarning(/.*/)
            navigation.section = "board"
            deliver(dataFor("a").rows)
            const page = findChild(panel, "boardPage")
            const view = page.view
            view.project = view.choices[1].id
            compare(view.rows.length, 1)

            page.feed.refresh()
            channel.received({rows: [{id: "a", name: "Alpha", generation: 2}]})
            const selector = findChild(panel, "board-project")
            verify(!selector.displayText.includes("a@1"))
            const changed = dataFor("a")
            changed.source = "a@2"
            branch.received(changed)
            compare(view.project, "")
            compare(view.rows.length, 1)
            compare(view.rows[0].uid, "a@2:7")
        }

        /**
         * Выбранная колонка телефона не сбрасывается при обновлении данных.
         * Если исчез последний нестандартный статус, возвращаемся к началу.
         */
        function test_phoneRefresh() {
            failOnWarning(/.*/)
            screen.width = 392
            navigation.section = "board"
            deliver(dataFor("a", "declined").rows)
            const page = findChild(panel, "boardPage")
            page.view.kanban = true
            const columns = findChild(panel, "board-columns")
            const last = findChild(panel, "board-lane-other")
            tryCompare(last, "visible", true)
            mouseClick(last)
            tryCompare(page.view, "column", "other")
            tryVerify(() => columns.atXEnd)

            page.feed.refresh(true)
            deliver(dataFor("a", "declined").rows)
            waitForRendering(columns)
            compare(page.view.column, "other")
            verify(columns.atXEnd)

            page.feed.refresh(true)
            deliver(dataFor("a", "todo").rows)
            tryCompare(page.view, "column", "todo")
            tryVerify(() => columns.atXBeginning)

            page.feed.refresh(true)
            const rows = dataFor("a", "todo").rows.concat(
                dataFor("a", "done").rows.map(row => Object.assign({}, row, {id: "8"})))
            deliver(rows)
            page.view.status = "done"
            tryCompare(page.view, "column", "done")
            tryVerify(() => columns.atXEnd)
            screen.width = 800
        }

        // Пока три источника отвечают по очереди, отслеживаем каждый кадр
        // и прокручиваем дальше. Итоговый ответ не должен вернуть старое место.
        function test_boardRefreshDuringScroll() {
            failOnWarning(/.*/)
            screen.width = 1460
            navigation.section = "board"
            const page = panel.board
            const list = findChild(page, "section-list")
            const search = findChild(page, "section-search")
            const data = dataFor("a")
            const task = data.rows[0]
            data.rows = Array.from({length: 80}, (_, i) => Object.assign({}, task, {id: String(i + 10)}))

            drivers()
            branch.received(data)
            second.received(dataFor("b"))
            branch.received(dataFor("c"))
            tryVerify(() => list.height > 0 && list.count === 82)
            list.positionViewAtIndex(12, ListView.Beginning)
            waitForRendering(list)
            const first = list.itemAtIndex(12)
            const width = search.width
            const offsets = []
            list.contentYChanged.connect(() => offsets.push(list.contentY - list.originY))

            page.feed.refresh(true)
            waitForRendering(page)
            compare(search.width, width)
            drivers()
            waitForRendering(list)
            compare(list.itemAtIndex(12), first)
            verify(!page.writable(first.task))
            second.received(dataFor("b"))
            waitForRendering(list)
            compare(offsets, [])

            list.positionViewAtIndex(20, ListView.Beginning)
            const next = list.itemAtIndex(20)
            const at = list.contentY
            offsets.length = 0
            const rows = data.rows.slice()
            rows[20] = Object.assign({}, rows[20], {title: "Уточнение"})
            branch.received(Object.assign({}, data, {rows}))
            waitForRendering(list)
            compare(list.itemAtIndex(20), next)
            compare(next.task.title, "Уточнение")
            second.received(dataFor("c"))
            waitForRendering(list)
            compare(offsets, [])
            compare(list.contentY, at)
            compare(search.width, width)
            verify(page.writable(next.task))
        }

        // Номера на двух досках совпадают. Даже после добавления задач
        // выше экрана сохраняем тот же источник и часть видимой строки.
        function test_boardInsertAbove() {
            failOnWarning(/.*/)
            navigation.section = "board"
            const page = panel.board
            const list = findChild(page, "section-list")
            const task = dataFor("a").rows[0]
            const rows = Array.from({length: 60}, (_, i) => Object.assign({}, task, {id: String(i + 1)}))
            drivers()
            branch.received(dataFor("a"))
            second.received(Object.assign({}, dataFor("b"), {rows}))
            branch.received(dataFor("c"))
            tryVerify(() => list.height > 0 && list.count === 62)
            list.positionViewAtIndex(7, ListView.Beginning)
            list.contentY += 13
            waitForRendering(list)
            const first = list.itemAtIndex(7)
            compare(first.task.uid, "b@1:7")

            page.feed.retry("a")
            branch.received(Object.assign({}, dataFor("a"), {rows}))
            tryCompare(list, "count", 121)
            waitForRendering(list)
            compare(list.itemAtIndex(66), first)
            compare(first.task.uid, "b@1:7")
            fuzzyCompare(list.contentY - first.y, 13, 1)

            page.feed.retry("a")
            branch.received(dataFor("a"))
            tryCompare(list, "count", 62)
            waitForRendering(list)
            compare(list.itemAtIndex(7), first)
            fuzzyCompare(list.contentY - first.y, 13, 1)
        }

        function catalogWithOneBoard() {
            channel.received({rows: [{
                id: "a",
                name: "Alpha",
                generation: 1
            }]})
        }

        function test_largeCounters_data() {
            return [
                {
                    tag: "phone",
                    width: 390
                },
                {
                    tag: "wide",
                    width: 1240
                }
            ]
        }

        // Первая тысяча задач меняет сразу три числа в шапке. При этом
        // соседняя роль и граница поля поиска должны оставаться на месте.
        function test_largeCounters(profile) {
            failOnWarning(/.*/)
            screen.width = profile.width
            navigation.section = "board"
            const page = panel.board
            const role = findChild(page, "board-role-review")
            const search = findChild(page, "section-search")
            const data = dataFor("a")
            const first = data.rows[0]
            data.personal.seen = {
                revision: 1,
                ids: {}
            }
            data.rows = Array.from({length: 1000}, (_, i) => Object.assign({}, first, {id: String(i + 1)}))
            catalogWithOneBoard()
            waitForRendering(page)
            const x = role.mapToItem(page, 0, 0).x
            const width = search.width

            branch.received(data)
            waitForRendering(page)
            compare(page.view.counts.mine, 1000)
            compare(role.mapToItem(page, 0, 0).x, x)
            compare(search.width, width)
        }

        function test_taskDetailsLayout_data() {
            return [300, 320, 390, 1240].map(width => ({
                tag: String(width),
                width
            }))
        }

        // Проект, роль и запуск приходят по разным каналам. Проверяем место
        // кнопок и читаемой строки, включая переносы этапа и отказ подсказки.
        function test_taskDetailsLayout(profile) {
            failOnWarning(/.*/)
            screen.width = profile.width
            navigation.desk.localMode = true
            navigation.section = "board"
            const page = panel.board
            const role = findChild(page, "board-role-review")
            const data = dataFor("a", "running")
            const first = data.rows[0]
            data.capabilities.timer = true
            data.rows = Array.from({length: 110}, (_, i) => Object.assign({}, first, {id: String(i + 7)}))
            catalogWithOneBoard()
            waitForRendering(page)
            const x = role.mapToItem(page, 0, 0).x
            branch.received(data)
            waitForRendering(page)
            compare(role.mapToItem(page, 0, 0).x, x)
            page.openTask(page.view.rows[0])
            const overview = findChild(page, "board-overview")
            const timer = findChild(page, "board-timer")
            const discuss = findChild(page, "board-discuss")
            const launch = findChild(page, "task-route-preview")
            const description = findChild(page, "board-description")
            const stage = findChild(overview, "board-field-pipeline")
            const position = () => timer.mapToItem(overview.contentItem, 0, 0).y
            tryVerify(() => timer.visible && timer.height > 0)
            waitForRendering(overview)
            const before = position()
            const width = discuss.width
            const task = Object.assign({}, first, {description: "Строка\n".repeat(160)})

            detail.received({
                task,
                capabilities: data.capabilities
            })
            waitForRendering(overview)
            compare(position(), before)
            overview.contentY = 500
            const line = () => description.mapToItem(page, 0, 0).y
            const top = line()
            routeOptions.received({options: {
                task: "7",
                source: "a@1",
                defaultRoute: "main"
            }})
            waitForRendering(overview)
            compare(position(), before)
            compare(discuss.width, width)
            const launchWidth = launch.width
            const running = {
                group: "running",
                state: "running",
                stage: "TESTS"
            }
            runs.received({activity: {"a@1:7": running}})
            waitForRendering(overview)
            compare(position(), before)
            compare(overview.contentY, 500)
            verify(stage.visible)
            const left = stage.x
            runWatch.received({})
            running.stage = "Тестирование сценариев работы в мобильном приложении"
            runs.received({activity: {"a@1:7": running}})
            waitForRendering(overview)
            verify(stage.lineCount > 1)
            compare(stage.x, left)
            compare(position(), before)
            compare(line(), top)
            compare(launch.width, launchWidth)

            runWatch.received({})
            runs.received({activity: {}})
            routeOptions.received({error: "offline"})
            waitForRendering(overview)
            verify(!launch.visible)
            compare(findChild(page, "task-route-title").text, page.labels.routeUnavailable)
            compare(discuss.width, width)
            compare(line(), top)
            const retry = findChild(page, "task-route-retry")
            verify(retry.visible && retry.enabled)
            routeOptions.reset()
            retry.clicked()
            verify(!retry.enabled)
            compare(routeOptions.last.task.source, "a@1")
            routeOptions.received({options: {
                task: "7",
                source: "a@1",
                error: "no_catalog"
            }})
            waitForRendering(overview)
            verify(launch.visible && launch.enabled)
            compare(launch.text, page.labels.routeToCatalog)
            compare(launch.width, launchWidth)
            compare(discuss.width, width)
            compare(line(), top)
            compare(write.last, null)
        }

        // Трекер может закрыть задачу раньше конвейера. Поздний ответ об этапе
        // сохраняет место чтения и не открывает запуск для завершённой задачи.
        function test_closedTaskActivity() {
            failOnWarning(/.*/)
            screen.width = 320
            navigation.desk.localMode = true
            navigation.section = "board"
            const page = panel.board
            const data = dataFor("a", "done")
            catalogWithOneBoard()
            branch.received(data)
            page.openTask(page.view.rows[0])
            detail.received({
                task: Object.assign({}, data.rows[0], {description: "Строка\n".repeat(90)}),
                capabilities: data.capabilities
            })
            const overview = findChild(page, "board-overview")
            const description = findChild(overview, "board-description")
            waitForRendering(overview)
            overview.contentY = 500
            const top = description.mapToItem(page, 0, 0).y

            runs.received({activity: {"a@1:7": {
                group: "waiting",
                state: "waiting",
                stage: "GATE_ACCEPT"
            }}})
            waitForRendering(overview)
            verify(findChild(overview, "board-field-pipeline").visible)
            verify(!findChild(overview, "task-route-preview").visible)
            compare(routeOptions.last, null)
            compare(description.mapToItem(page, 0, 0).y, top)
        }

        // Запущенный таймер без отметки старта показывает число из трекера.
        // Такой кадр можно сравнить целиком, не подменяя часы приложения.
        function timedCard(width) {
            screen.width = width
            screen.height = 824
            navigation.desk.localMode = true
            navigation.section = "board"
            const page = panel.board
            const data = dataFor("a", "in_progress")
            data.snapshotId = "tasks"
            data.capabilities.timer = true
            data.capabilities.checklist = true
            const row = data.rows[0]
            row.status = "В работе"
            row.running = true
            row.elapsed = 45
            catalogWithOneBoard()
            branch.received(data)
            page.openTask(page.view.rows[0])

            const card = {
                task: Object.assign({}, row, {
                    description: "Строка\n".repeat(90),
                    checks: [{
                        id: "1",
                        title: "Сверить данные",
                        depth: 1,
                        complete: false
                    }]
                }),
                capabilities: data.capabilities,
                snapshotId: "card"
            }
            detail.received(card)
            runs.received({
                snapshotId: "runs",
                activity: {"a@1:7": {
                    group: "running",
                    state: "running",
                    stage: "TESTS"
                }}
            })
            waitForRendering(page)
            return card
        }

        // Оба ожидания окна срабатывают одновременно. Изображение остаётся
        // прежним, хотя кнопки до ответа на последний запрос не принимают нажатия.
        function test_openTaskRefresh() {
            failOnWarning(/.*/)
            timedCard(390)
            const pane = findChild(panel.board, "board-detail")
            const pause = findChild(pane, "board-timer")
            const launch = findChild(pane, "task-route-preview")
            const actions = [pause, findChild(pane, "board-stop"), findChild(pane, "board-discuss"),
                launch, findChild(pane, "board-transition")]
            tryVerify(() => actions.every(button => button.visible && button.enabled))
            verify(timers.writable)
            launch.forceActiveFocus(Qt.TabFocusReason)
            waitForRendering(pane)
            verify(launch.background.focused)
            const before = grabImage(pane)

            watcher.received({})
            runWatch.received({})
            compare(runs.last.previousSnapshot, "runs")
            verify(!timers.writable && timers.refreshing)
            verify(!timers.toggle())
            verify(actions.every(button => !button.enabled && button.opacity === 1))
            catalogWithOneBoard()
            compare(branch.last.previousSnapshot, "tasks")
            verify(branch.last.background)
            waitForRendering(pane, 250)
            verify(grabImage(pane).equals(before))
            runs.received({unchanged: true})
            branch.received({unchanged: true})
            compare(detail.last.previousSnapshot, "card")
            waitForRendering(pane, 250)
            verify(grabImage(pane).equals(before))
            verify(actions.every(button => !button.enabled && button.opacity === 1))
            mouseClick(pause)
            compare(write.last, null)
            detail.received({unchanged: true})
            verify(actions.every(button => button.enabled))
            verify(timers.writable && !timers.refreshing)
            verify(!pane.refreshing)
            verify(launch.activeFocus && launch.background.focused)

            watcher.received({})
            const copy = findChild(pane, "board-copy")
            copy.forceActiveFocus(Qt.TabFocusReason)
            catalogWithOneBoard()
            branch.received({unchanged: true})
            detail.received({unchanged: true})
            verify(copy.activeFocus && !launch.background.focused)

            panel.board.feed.refresh()
            verify(!pause.enabled && pause.opacity < 1)
            verify(!timers.writable && !timers.refreshing)
        }

        // Звезда и чек-лист используют собственные кнопки. Проверяем рамку
        // на время блокировки и после ответа, в том числе при прокрутке.
        function test_openTaskFocus() {
            failOnWarning(/.*/)
            timedCard(390)
            const pane = findChild(panel.board, "board-detail")
            const overview = findChild(pane, "board-overview")
            const copy = findChild(pane, "board-copy")
            for (const name of ["board-detail-star", "board-check-1"]) {
                if (name === "board-check-1") {
                    overview.contentY = overview.contentHeight - overview.height
                }
                const button = findChild(pane, name)
                verify(button.visible && button.enabled)
                button.forceActiveFocus(Qt.TabFocusReason)
                verify(button.activeFocus && button.background.focused)
                watcher.received({})
                catalogWithOneBoard()
                verify(!button.enabled && button.background.focused)
                branch.received({unchanged: true})
                detail.received({unchanged: true})
                verify(button.enabled && button.activeFocus && button.background.focused)

                copy.forceActiveFocus(Qt.TabFocusReason)
                verify(copy.activeFocus && !button.background.focused)
                button.forceActiveFocus(Qt.MouseFocusReason)
                verify(button.activeFocus && !button.background.focused)
            }
        }

        // У сенсорных кнопок увеличенная высота, а у жирного шрифта больше
        // ширина надписи. Ни время, ни статус не должны сдвинуть текст.
        function test_openTaskTimer() {
            failOnWarning(/.*/)
            Skin.touch = true
            Skin.appearance = Object.assign({}, Skin.options.defaults, {
                density: 0,
                weight: 2
            })
            const card = timedCard(320)
            const pane = findChild(panel.board, "board-detail")
            const overview = findChild(pane, "board-overview")
            const value = findChild(pane, "board-time-value")
            const check = findChild(pane, "board-check-1")
            const description = findChild(pane, "board-description")
            const line = () => description.mapToItem(pane, 0, 0).y
            verify(check && check.enabled)
            overview.contentY = 500
            const top = line()

            for (const fields of [
                {
                    running: false,
                    elapsed: 10000000,
                    status: "В работе (таймер не идёт)"
                },
                {
                    running: false,
                    timerKnown: false
                },
                {
                    running: true,
                    started: Math.floor(panel.board.now / 1000) - 60
                }
            ]) {
                watcher.received({})
                catalogWithOneBoard()
                branch.received({unchanged: true})
                detail.received({
                    task: Object.assign({}, card.task, fields, {
                        checks: card.task.checks.map(item => Object.assign({}, item))
                    }),
                    capabilities: card.capabilities
                })
                waitForRendering(pane)
                verify(!value.truncated)
                compare(line(), top)
                compare(overview.contentY, 500)
                verify(findChild(pane, "board-check-1") === check)
            }
        }

        // Чтение обсуждения может закончиться позже, чем проверка карточки.
        // Кнопка с черновиком сохраняет вид, но ожидает оба ответа.
        function test_openTaskDraft() {
            failOnWarning(/.*/)
            timedCard(390)
            const pane = findChild(panel.board, "board-detail")
            pane.loadTab("comments")
            extra.received({
                rows: [],
                snapshotId: "discussion"
            })
            const editor = findChild(pane, "board-comment-text")
            const send = findChild(pane, "board-send-comment")
            verify(!send.enabled && send.opacity < 1)
            editor.text = "Ответ"
            verify(send.enabled)
            watcher.received({})
            catalogWithOneBoard()
            branch.received({unchanged: true})
            compare(extra.last.previousSnapshot, "discussion")
            verify(!send.enabled && send.opacity === 1)
            detail.received({unchanged: true})
            verify(!send.enabled && send.opacity === 1)
            extra.received({unchanged: true})
            verify(send.enabled && !send.refreshing)
            compare(editor.text, "Ответ")
            compare(write.last, null)
            editor.text = ""
        }

        // Обрыв связи во время чтения оставляет прежнюю строку на экране.
        // Повторная проверка не снимает ошибку до успешного ответа карточки.
        function test_openTaskOffline() {
            failOnWarning(/.*/)
            const card = timedCard(320)
            const pane = findChild(panel.board, "board-detail")
            const overview = findChild(pane, "board-overview")
            const description = findChild(pane, "board-description")
            const error = findChild(pane, "board-detail-error")
            const retry = findChild(pane, "board-detail-retry")
            const line = () => description.mapToItem(pane, 0, 0).y
            overview.contentY = 500
            const top = line()

            watcher.received({})
            catalogWithOneBoard()
            branch.received({unchanged: true})
            detail.received({error: "offline"})
            waitForRendering(pane)
            verify(error.visible && retry.visible)
            verify(!pane.writable && !pane.refreshing)
            compare(line(), top)
            retry.clicked()
            branch.received({unchanged: true})
            verify(error.visible)
            verify(!pane.writable && !pane.refreshing)
            detail.received({unchanged: true})
            waitForRendering(pane)
            verify(!error.visible && pane.writable)
            compare(line(), top)

            watcher.received({})
            catalogWithOneBoard()
            branch.received({error: "offline"})
            waitForRendering(pane)
            verify(error.visible && !pane.writable)
            verify(!findChild(pane, "task-route-preview").visible)
            verify(!timers.toggle())
            compare(line(), top)
            retry.clicked()
            branch.received({unchanged: true})
            detail.received(card)
            waitForRendering(pane)
            compare(line(), top)
            verify(!error.visible && pane.writable)
            compare(write.last, null)
        }

        // Точное совпадение подтверждает адрес и обновляет время проверки.
        // После смены поколения старую отметку в следующий запрос не переносим.
        function test_unmodifiedBranch() {
            failOnWarning(/.*/)
            navigation.section = "board"
            const page = panel.board
            const data = dataFor("a")
            data.snapshotId = "tasks"
            drivers()
            branch.received(data)
            second.received(dataFor("b"))
            branch.received(dataFor("c"))
            const rows = page.view.rows
            const task = rows[0]
            page.feed.retry("a")
            compare(branch.last.previousSnapshot, "tasks")
            verify(!page.writable(task))
            branch.received({unchanged: true})
            verify(page.writable(task))
            verify(rows === page.view.rows)
            page.feed.retry("b")
            branch.received(dataFor("b", "done"))
            verify(page.view.rows[0] === task)
            compare(page.view.rows[1].lane, 3)
            page.feed.refresh(true)
            drivers(2)
            compare(branch.last.previousSnapshot, "")
            verify(!page.writable(task))
        }

        // Пока тихое чтение подтверждает пустую выдачу, кнопка сброса
        // остаётся доступной по прежним координатам.
        function test_emptyRefresh() {
            failOnWarning(/.*/)
            navigation.section = "board"
            const page = panel.board
            const rows = dataFor("a").rows
            deliver(rows)
            page.view.search = "Нет такой задачи"
            const clear = findChild(page, "board-empty-action")
            tryVerify(() => clear.visible && clear.height > 0)
            verify(waitForPolish(screen.Window.window))
            const before = clear.mapToItem(page, 0, 0)
            page.feed.refresh(true)
            verify(waitForPolish(screen.Window.window))
            verify(clear.visible)
            compare(clear.mapToItem(page, 0, 0), before)
            mouseClick(clear)
            compare(page.view.search, "")
            deliver(rows)
            compare(page.view.rows.length, rows.length)
        }

        // Проверяем обе компактные раскладки с разными ограничениями ширины.
        // На телефоне нет отдельного подвала с аватаром.
        function test_activityHeight_data() {
            return [
                {
                    tag: "phone",
                    kanban: false
                },
                {
                    tag: "kanban",
                    kanban: true
                }
            ]
        }

        // Отметка попытки приходит после самих задач. В узком списке
        // и канбане она не должна сдвигать следующую карточку даже при сбое.
        function test_activityHeight(data) {
            failOnWarning(/.*/)
            screen.width = data.kanban ? 1180 : 350
            navigation.desk.localMode = true
            navigation.section = "board"
            const page = panel.board
            const row = dataFor("a").rows[0]
            page.view.kanban = data.kanban
            deliver([row, Object.assign({}, row, {id: "8"})])
            const name = data.kanban ? "board-cards-todo" : "section-list"
            tryVerify(() => !!findChild(page, name)?.itemAtIndex(1))
            const list = findChild(page, name)
            waitForRendering(list)
            const first = list.itemAtIndex(0)
            const next = list.itemAtIndex(1)
            const top = next.y
            const running = {
                group: "running",
                state: "running",
                stage: "TESTS"
            }

            runs.received({activity: {"a@1:7": running}})
            tryVerify(() => !!findChild(first, "board-run-a-7")?.visible)
            waitForRendering(list)
            compare(next.y, top)
            runWatch.received({})
            runs.received({error: "offline"})
            waitForRendering(list)
            compare(next.y, top)
            verify(!findChild(first, "board-run-a-7")?.visible)
        }

        // Комментарии дописываются внизу. Ушедший вверх читатель остаётся
        // на исходном сообщении, а у конца видно последнее поступление.
        function test_commentScroll() {
            failOnWarning(/.*/)
            navigation.section = "board"
            const page = panel.board
            const data = dataFor("a")
            catalogWithOneBoard()
            branch.received(data)
            page.openTask(page.view.rows[0])
            detail.received({
                task: data.rows[0],
                capabilities: data.capabilities
            })
            const pane = findChild(page, "board-detail")
            pane.loadTab("comments")
            const list = findChild(pane, "board-comments")
            const rows = Array.from({length: 40}, (_, i) => ({
                author: "А",
                text: "Ответ " + i
            }))
            extra.received({rows})
            tryVerify(() => list.height > 0 && list.atYEnd && !list.atYBeginning)
            list.positionViewAtIndex(9, ListView.Beginning)
            waitForRendering(list)
            const offset = list.contentY
            const previous = list.itemAtIndex(9)
            const line = () => previous.mapToItem(pane, 0, 0).y
            const top = line()
            pane.reload()
            extra.received({rows: rows.concat({
                author: "Б",
                text: "Новый ответ"
            })})
            waitForRendering(list)
            compare(list.itemAtIndex(9), previous)
            compare(list.contentY, offset)

            pane.reload()
            extra.received({error: "offline"})
            waitForRendering(list)
            compare(list.count, 41)
            compare(list.contentY, offset)
            compare(line(), top)
            const retry = findChild(pane, "board-comments-retry")
            retry.clicked()
            verify(retry.visible && !retry.enabled)
            compare(line(), top)
            list.positionViewAtEnd()
            pane.reload()
            extra.received({rows: rows.concat(rows)})
            tryVerify(() => list.count === 80 && list.atYEnd)
        }

        function test_kanbanLaneOffset_data() {
            return [
                {
                    tag: "narrow",
                    width: 800
                },
                {
                    tag: "wide",
                    width: 1540
                }
            ]
        }

        // Пятая колонка не меняет ширину соседей и переносы в заголовке.
        // Проверяем также смещение до карточки и сам экземпляр строки.
        function test_kanbanLaneOffset(data) {
            failOnWarning(/.*/)
            screen.width = data.width
            navigation.section = "board"
            const row = dataFor("a").rows[0]
            row.title = "Длинное название задачи для проверки переносов в канбане"
            const rows = Array.from({length: 30}, (_, i) => Object.assign({}, row, {id: String(i + 1)}))
            deliver(rows)
            const page = findChild(panel, "boardPage")
            page.view.kanban = true
            tryVerify(() => !!findChild(panel, "board-cards-todo"))
            const cards = findChild(panel, "board-cards-todo")
            tryCompare(cards, "count", rows.length)
            waitForRendering(cards)
            cards.positionViewAtIndex(12, ListView.Beginning)
            const offset = cards.contentY - cards.originY
            const tile = cards.itemAtIndex(12)
            const width = cards.width
            const height = tile.height
            verify(offset > 0)

            page.feed.refresh(true)
            deliver(rows)
            waitForRendering(cards)
            fuzzyCompare(cards.contentY - cards.originY, offset, 1)
            compare(cards.itemAtIndex(12), tile)

            const extra = Object.assign({}, row, {
                kind: "unknown",
                id: "50"
            })
            page.feed.refresh(true)
            deliver(rows.concat(extra))
            waitForRendering(cards)
            compare(page.view.columns.length, 5)
            compare(findChild(panel, "board-cards-todo"), cards)
            compare(cards.width, width)
            compare(tile.height, height)
            fuzzyCompare(cards.contentY - cards.originY, offset, 1)
            page.feed.refresh(true)
            deliver(rows)
            waitForRendering(cards)
            compare(page.view.columns.length, 4)
            compare(cards.itemAtIndex(12), tile)
            compare(cards.width, width)
        }

        // Первая ветка успевает раньше раскладки списка и остальных досок.
        // За время отсутствия сверху появилась строка. Восстанавливаем прежнюю
        // задачу с точностью до пикселя уже при получении её владельца.
        function test_returnDuringLoad() {
            failOnWarning(/.*/)
            screen.width = 1400
            navigation.section = "board"
            const batch = dataFor("a")
            batch.rows = Array.from({length: 85}, (_, i) =>
                Object.assign({}, batch.rows[0], {id: String(i + 10)}))
            drivers()
            branch.received(batch)
            second.received(dataFor("b"))
            branch.received(dataFor("c"))
            const list = findChild(panel, "section-list")
            tryVerify(() => list.height > 0 && list.count === 87)
            list.positionViewAtIndex(34, ListView.Beginning)
            list.contentY += 7
            waitForRendering(list)
            const key = list.itemAtIndex(34).task.uid
            navigation.section = "sandboxes"
            navigation.section = "board"

            const next = findChild(panel, "section-list")
            const added = Object.assign({}, batch.rows[0], {id: "369"})
            drivers()
            branch.received(Object.assign({}, batch, {rows: [added].concat(batch.rows)}))
            tryVerify(() => next.indexAt(0, next.contentY) === 35)
            const first = next.itemAtIndex(35)
            compare(first.task.uid, key)
            fuzzyCompare(next.contentY - first.y, 7, 1)
            verify(panel.board.feed.busy)
            second.received(dataFor("b"))
            branch.received(dataFor("c"))
            waitForRendering(next)
            compare(next.itemAtIndex(35), first)
            fuzzyCompare(next.contentY - first.y, 7, 1)

            next.flick(0, -1500)
            tryVerify(() => next.moving)
            const start = next.contentY
            panel.board.feed.refresh(true)
            drivers()
            branch.received(batch)
            second.received(dataFor("b"))
            branch.received(dataFor("c"))
            verify(next.moving)
            tryVerify(() => next.contentY > start)
        }

        /**
         * Проверяем отметку на длинном списке, уход и возврат в раздел.
         * Укороченная выдача и смена порта не наследуют неверное смещение.
         */
        function test_return() {
            failOnWarning(/.*/)
            const rows = Array.from({length: 1000}, (_, i) => ({
                id: String(i + 1),
                title: "task " + i,
                status: "ok",
                roles: ["mine"],
                kind: "todo",
                deadline: "",
                created: "",
                responsible: "",
                project: ""
            }))

            navigation.section = "board"
            compare(channel.last.module, "board")
            deliver(rows)
            const list = findChild(panel, "section-list")
            tryCompare(list, "count", rows.length)
            findChild(panel, "section-search").text = "task"
            tryVerify(() => list.contentHeight > list.height + 600)
            list.contentY = list.originY + 520
            tryCompare(list, "contentY", list.originY + 520)
            const page = findChild(panel, "boardPage")
            compare(page.view.rows[8].id, "9")
            verify(page.view.rows[8].driver.rows === undefined)
            verify(page.view.rows[8].driver.personal === undefined)
            verify(page.act(page.view.rows[8], "favorite", {value: true}))
            write.received({personal: {favorites: {revision: 2, ids: {"9": true}}}})
            tryCompare(list, "contentY", list.originY + 520)
            compare(page.feed.sources[0].personal.favorites?.ids["9"], true)
            verify(page.view.rows[8].favorite)
            navigation.section = "sandboxes"
            compare(sandboxOverview.last.module, "sandboxes")
            compare(channel.last, null)
            compare(findChild(panel, "section-search").text, "")
            navigation.section = "board"
            compare(channel.last.module, "board")
            compare(findChild(panel, "section-search").text, "task")
            deliver(rows)
            const next = findChild(panel, "section-list")
            tryVerify(() => Math.abs(next.contentY - next.originY - 520) < 1)
            navigation.home()
            compare(channel.last, null)
            navigation.section = "board"
            deliver(rows.slice(0, 1))
            const shortList = findChild(panel, "section-list")
            tryCompare(shortList, "count", 1)
            tryCompare(shortList, "contentY", shortList.originY)
            navigation.home()
            bus.connectionChanged()
            navigation.section = "board"
            compare(findChild(panel, "section-search").text, "")
            navigation.home()
        }
    }
}
