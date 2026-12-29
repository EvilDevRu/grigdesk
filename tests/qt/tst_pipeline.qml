pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/theme"
import "../../client/ui/components/route" as Route
import "../../client/ui/state" as State
import "../../client/ui/modules/pipeline" as Pipeline

Item {
    id: screen
    width: Math.ceil(480 * Screen.devicePixelRatio)
    height: Math.ceil(200 * Screen.devicePixelRatio)

    Pipeline.RunStyle {
        id: fmt
        labels: ({
            pipeCommand: "Команда",
            working: "В работе",
            pipePending: "Впереди",
            pipePassed: "Пройден",
            agent: "Агент"
        })
    }

    Component {
        id: runDiagram
        Pipeline.RunDiagram {
            // Снимок экрана в Qt Test ограничен его размером в физических
            // пикселях. На экране с масштабом больше 100% нужны оба этапа.
            width: screen.width / Screen.devicePixelRatio
            height: screen.height / Screen.devicePixelRatio
            pane: null
        }
    }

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

    Channel { id: queue }
    Channel { id: card }
    Channel { id: watch }
    Channel { id: document }
    Channel { id: diff }
    Channel { id: activity }
    Channel { id: conversation }
    Channel { id: write }

    Route.RouteLayout {
        id: diagram
        stages: []
        edges: []
        viewport: 720
        compact: false
        expanded: false
    }
    Pipeline.RewindAnswers {
        id: questions
        labels: ({
            pipeRewindAnswers: "Уточнения",
            pipeRewindAnswer: "Ответ",
            pipeAnswerText: "Ваш ответ"
        })
        width: screen.width
        questions: []
    }
    State.Operations { id: jobs }
    Pipeline.PipelineWriter {
        id: writer
        registry: jobs
        reader: write
    }
    Pipeline.PipelineModel {
        id: view
        rows: feed.rows
        memory: ({})
        labels: ({ allProjects: "Все" })
        catalog: QtObject {
            function project(id) {
                return id === "a" ? {title: "Atlas"} : null
            }
        }
    }
    Pipeline.PipelineFeed {
        id: feed
        host: QtObject {
            readonly property var reader: queue
            readonly property var nav: QtObject {
                readonly property var desk: QtObject {
                    readonly property bool localMode: true
                    property bool connected: true
                    readonly property var pipelineWriter: writer
                    readonly property var readers: ({
                        pipeWatch: watch,
                        pipeCard: card,
                        pipeDoc: document,
                        pipeLog: activity,
                        pipeDiscussion: conversation,
                        pipeDiff: diff
                    })
                }
            }
        }
        onListed: {
            if (feed.queue.error) {
                return
            }
            if (view.key(view.selected) === view.key(owner)) {
                loadCard(view.selected)
            } else {
                select(view.selected)
            }
        }
    }

    TestCase {
        name: "Pipeline"
        when: windowShown
        readonly property string longId: "9007199254740993123"

        function run(id, group, title, time, profile = "a") {
            return {
                id,
                profile,
                title,
                group,
                updated: time,
                live: false,
                attempt: "first"
            }
        }

        function jobsList() {
            return [
                run("7", "running", "Правки", 10),
                run("6", "finished", "Релиз", 8, "old"),
                run("5", "waiting", "Макет", 3, "old"),
                run(longId, "waiting", "Приёмка", 4),
                run("1", "stopped", "Проверка", 5)
            ]
        }

        function stage(id, document = "") {
            return {
                id,
                document
            }
        }

        function gate(revision = "original") {
            return {
                card: {
                    nodes: [stage("scout", "recon"), stage("gate_accept", "report")],
                    current: "gate_accept",
                    live: false,
                    command: "gate",
                    revision
                }
            }
        }

        // Ответ списка и граф идут по разным каналам. Локальный
        // тест не должен неявно продвигать запросы сам по таймеру.
        function init() {
            view.reset()
            view.choice = ""
            view.opened = false
            feed.desk.connected = true
            view.recent = true
            feed.start()
            compare(queue.last.kind, "list")
            compare(watch.last.kind, "watch")
            queue.received({rows: jobsList()})
            compare(card.last.task, longId)
            card.received(gate())
            compare(diff.last.kind, "changes")
            compare(document.last.document, "report")
        }

        // Сбрасываем настройки анимации и завершаем все записи, чтобы новый
        // сценарий начинался с обычной темы и свободной очереди.
        function cleanup() {
            Skin.appearance = Skin.options.defaults
            feed.stop()

            if (writer.running) {
                write.received({error: "offline"})
            }

            compare(jobs.busy, false)
            compare(watch.last, null)
        }

        // Фильтры и сортировка сохраняют номер строкой. Профиль,
        // исчезнувший из каталога, доступен среди архивных задач.
        function test_groupsAndSelection() {
            compare(view.visible.map(row => row.id), [longId, "5", "1", "7", "6"])
            compare(view.projects.map(item => item.label), ["Все", "Atlas", "old"])
            view.choice = view.key(view.selected)
            view.recent = false
            compare(view.visible[0].id, "5")
            compare(view.selected.id, longId)
            view.project = "old"
            compare(view.count("all"), 2)
            view.group = "finished"
            compare(view.selected.id, "6")
            view.search = "РЕлИЗ"
            compare(view.count("waiting"), 0)
            view.reset()
            view.search = "#" + longId
            compare(view.visible.length, 1)
            const selected = view.selected
            const other = Object.assign({}, selected, {attempt: "next"})
            verify(view.key(selected) !== view.key(other))
            view.remember()
            compare(view.memory.choice, view.key(selected))
        }

        // Закрытие относится к прогону целиком, в том числе по завершении.
        // Архивный просмотр, смена статуса и отключение запрещают запись.
        function test_closeCompleted() {
            verify(!feed.canClose)

            const result = gate()

            result.card.closure = {
                kind: "close",
                shared: true,
                port: "4303"
            }
            result.card.command = ""
            result.card.terminal = "completed"
            feed.refresh()
            queue.received({rows: jobsList()})
            card.received(result)
            verify(!feed.canClose)

            const row = Object.assign({}, feed.owner, {
                group: "finished",
                state: "completed",
                terminal: true
            })

            feed.refresh()
            queue.received({rows: [row]})
            card.received(result)
            verify(feed.canClose)
            verify(!feed.writable)
            verify(!feed.canStopFirst)
            feed.choose("scout")
            verify(feed.canClose)
            feed.openHistory("previous")
            verify(!feed.canClose)
            feed.show("result")
            verify(feed.canClose)
            feed.desk.connected = false
            verify(!feed.canClose)
        }

        // Пока исполнитель работает, разрешена только остановка.
        // После её ответа ждём новый граф и отдельный выбор человека.
        function test_stopBeforeRemoval() {
            const result = gate()
            const row = Object.assign({}, feed.owner, {live: true})
            const count = write.count

            result.card.closure = {
                kind: "down",
                shared: false,
                port: "4303"
            }
            result.card.live = true
            result.card.command = "stop"
            feed.refresh()
            queue.received({rows: [row]})
            card.received(result)
            verify(!feed.canClose)
            verify(feed.canStopFirst)
            verify(writer.submit(feed.address("stop")))
            verify(!feed.canStopFirst)
            write.received({notice: "pipeStopped"})
            verify(feed.rechecking)
            verify(!feed.canClose)
            queue.received({rows: jobsList()})

            const paused = gate("paused")

            paused.card.command = "resume"
            paused.card.closure = result.card.closure
            card.received(paused)
            verify(feed.canClose)
            verify(!feed.canStopFirst)
            compare(write.count, count + 1)
            compare(write.last.kind, "stop")
        }

        // Кнопки нельзя включить устаревшим ответом. После подтверждения
        // заново читаем и граф, и документ, даже если изменился только текст.
        function test_writeWhileRefreshing() {
            document.received({basis: "one"})
            feed.refresh()
            queue.received({rows: jobsList()})
            verify(feed.graph.busy)
            const request = feed.address("approve")
            const previous = write.count
            verify(writer.submit(request))
            verify(!writer.submit(request))
            verify(jobs.busy)
            compare(write.count, previous + 1)
            verify(!feed.writable)
            watch.received({})
            write.received({error: "pipeUnconfirmed"})
            verify(feed.rechecking)
            verify(!feed.writable)
            verify(!feed.doc)
            card.received(gate())
            verify(!feed.writable)
            queue.received({rows: jobsList()})
            card.received(gate("after"))
            verify(!feed.doc)
            compare(document.last.revision, "after")
            document.received({basis: "two"})
            verify(feed.writable)
            compare(feed.doc.basis, "two")
            compare(write.count, previous + 1)
        }

        // Переоткрытие прошлого узла отменяет предыдущий документ.
        // Фоновый переход на новую голову сохраняет явный выбор человека.
        function test_newVisit() {
            feed.choose("scout")
            compare(document.last.document, "recon")
            document.received({text: "ok"})
            compare(feed.node.id, "scout")
            verify(!feed.following)
            feed.refresh()
            queue.received({rows: jobsList()})
            card.received(gate("after"))
            compare(feed.node.id, "scout")
            compare(document.last.document, "recon")
            verify(!feed.doc)
            feed.choose("gate_accept")
            compare(document.last.document, "report")
            verify(feed.following)
            feed.show("journal")
            compare(activity.last.kind, "journal")
            feed.select(view.visible[2])
            compare(card.last.task, "1")
            compare(document.last, null)
            compare(activity.last, null)
            compare(diff.last, null)
        }

        // Несколько сигналов SSE во время запроса дают одно повторное
        // чтение. Отказ сети оставляет видимую версию только для чтения.
        function test_coalescingAndOffline() {
            const n = queue.count
            watch.received({})
            watch.received({})
            watch.received({})
            compare(queue.count, n + 1)
            queue.received({rows: jobsList()})
            card.received(gate())
            tryCompare(queue, "count", n + 2)
            queue.received({error: "offline"})
            verify(!feed.writable)
            compare(view.visible.length, 5)
            compare(feed.revision, "original")
            feed.refresh(true)
            queue.received({rows: jobsList()})
            card.received(gate())
            verify(feed.writable)
        }

        // Пропуски не сдвигают номера вопросов. Смена набора удаляет
        // даже незавершённый ответ на прошлое замечание.
        function test_numberedAnswers() {
            questions.questions = [{summary: "Первый"}, {summary: "Второй"}]
            const field = findChild(questions, "pipeline-answer-1")
            verify(field)
            field.text = "  Учитывать регион  "
            compare(questions.combine(" Ещё "), "Уточнения\n\n2. Второй\n   Ответ: Учитывать регион\n\nЕщё")
            questions.questions = []
            compare(questions.combine(""), "")
        }

        // Запись стенда может устареть за время перехода. Даже на большом
        // экране не подставляем первый попавшийся прогон вместо запрошенного.
        function test_standLink() {
            const row = view.selected

            view.fromStand = true
            view.choice = view.key(Object.assign({}, row, {attempt: "missing"}))
            view.reconcile(true)
            compare(view.selected, null)
            view.choice = view.key(row)
            view.reconcile(true)
            compare(view.selected.id, row.id)
            verify(!view.fromStand)
        }

        // Замена попытки сохраняет номер, но сбрасывает открытие
        // карточки. Возврат прежней строки не открывает её автоматически.
        function test_attemptDisappeared() {
            view.choice = view.key(view.selected)
            view.opened = true
            const rows = jobsList()
            rows[3].attempt = "new"
            feed.refresh()
            queue.received({rows})
            view.reconcile(false)
            verify(!view.opened)
            verify(!view.preferred)
            compare(view.selected.id, longId)
            compare(view.selected.attempt, "new")
        }

        // Разрыв соединения отзывает чтения, сохраняя уже показанные данные.
        // Решения снова доступны только после новой проверки сервера.
        function test_reconnect() {
            const count = watch.count
            document.received({basis: "read"})
            feed.refresh()
            feed.desk.connected = false
            compare(watch.last, null)
            compare(queue.last, null)
            compare(feed.doc.basis, "read")
            compare(feed.queue.error, "offline")
            verify(!feed.writable)
            feed.refresh(true)
            compare(queue.last, null)

            feed.desk.connected = true
            compare(watch.count, count + 1)
            queue.received({rows: jobsList()})
            verify(!feed.writable)
            card.received(gate("updated"))
            verify(feed.writable)
            verify(!feed.doc)
            compare(document.last.revision, "updated")
        }

        // Первому кадру даём время на раскладку и подсветку выбора. Дальше
        // на схеме меняется только обводка выполняемого этапа.
        function checkMotion(moving) {
            wait(Skin.motion.feedback + 50)

            const first = grabImage(screen)

            if (moving) {
                tryVerify(() => !grabImage(screen).equals(first))
            } else {
                wait(120)
                verify(grabImage(screen).equals(first))
            }
        }

        // Выбор соседнего шага не переносит индикатор. При смене этапа
        // он переходит с ромба команды на круг агента и в компактной схеме.
        function test_runningOutline() {
            const row = Object.assign({}, feed.owner, {
                live: true,
                group: "running"
            })
            const sandbox = {
                id: "sandbox",
                label: "Песочница",
                kind: "code",
                status: "run",
                point: [0, 0]
            }
            const plan = {
                id: "plan",
                label: "План",
                kind: "agent",
                status: "pending",
                point: [1, 0]
            }
            const live = {
                current: sandbox.id,
                live: true,
                nodes: [sandbox, plan],
                edges: []
            }

            feed.select(row)
            card.received({card: live})

            const graph = createTemporaryObject(runDiagram, screen, {
                panel: {
                    feed,
                    style: fmt
                }
            })

            verify(graph)
            feed.choose(plan.id)
            verify(findChild(graph, "pipeline-step-sandbox").working)
            verify(!findChild(graph, "pipeline-step-plan").working)
            checkMotion(true)

            const running = Object.assign({}, live, {
                current: plan.id,
                nodes: [
                    Object.assign({}, sandbox, {status: "done"}),
                    Object.assign({}, plan, {status: "run"})
                ]
            })

            graph.compact = true
            feed.loadCard(row)
            card.received({card: running})
            verify(findChild(graph, "pipeline-step-plan").working)
            verify(!findChild(graph, "pipeline-step-sandbox").working)
            checkMotion(true)

            for (const patch of [{stall: {}}, {live: false}, {terminal: "completed"}, {readOnly: true}]) {
                feed.loadCard(row)
                card.received({card: Object.assign({}, running, patch)})
                verify(!findChild(graph, "pipeline-step-plan").working)
            }

            feed.loadCard(row)
            card.received({card: running})
            Skin.appearance = Object.assign({}, Skin.options.defaults, {motion: 0})
            verify(findChild(graph, "pipeline-step-plan").working)
            checkMotion(false)

            feed.desk.connected = false
            verify(!findChild(graph, "pipeline-step-plan").working)
        }

        // Пересекающиеся возвраты, дуга между рядами и обход нескольких
        // рядов должны оставить свободными сами вершины и их подписи.
        function test_routeLayout() {
            diagram.compact = false
            diagram.expanded = false
            diagram.stages = [[0, 0], [1, 0], [2, 0], [2, 1], [1, 1], [0, 2]].map((point, id) => ({
                point,
                id
            }))
            diagram.edges = [[2, 0], [4, 0], [5, 1]].map(([from, to]) => ({
                from,
                to,
                back: true
            }))

            const strip = diagram.drawing
            compare(strip.links.length, 3)
            verify(strip.links[0].track > strip.links[1].track)
            verify(strip.links[1].track > strip.links[2].track)
            verify(strip.links[2].track > 0)

            diagram.expanded = true
            const map = diagram.drawing
            compare(map.points.get(2).x, map.points.get(3).x)
            verify(map.links[1].track > map.points.get(0).y)
            verify(map.links[1].track < map.points.get(4).y)
            verify(map.links[2].side < map.points.get(0).x)
            verify(map.links[2].toTrack < map.links[2].track)

            diagram.expanded = false
            diagram.compact = true
            compare(diagram.drawing.links.length, 0)
        }

        // У последней дуги подпись центрируется на линии. Вся её нижняя
        // половина должна войти в схему даже при плотном размещении рядов.
        function test_returnBelowRoute() {
            diagram.compact = false
            diagram.expanded = true
            diagram.tight = true
            diagram.stages = [[0, 0], [1, 0], [1, 1], [0, 1]].map((point, id) => ({
                point,
                id
            }))
            diagram.edges = [{
                from: 3,
                to: 2,
                back: true,
                layout: "arc_down"
            }]

            const map = diagram.drawing

            verify(map.height >= map.links[0].track + diagram.pitch / 2)
            diagram.tight = false
        }

        // Чтение принадлежит разделу, а команда — всему окну.
        // Возвращение ответа не перезапускает закрытую подписку.
        function test_leaveDuringWrite() {
            verify(writer.submit(feed.address("reject")))
            feed.stop()
            verify(jobs.busy)
            compare(watch.last, null)
            write.received({notice: "pipeResumed"})
            verify(!jobs.busy)
            compare(queue.last, null)
            compare(card.last, null)
            compare(feed.owner, null)
        }
    }
}
