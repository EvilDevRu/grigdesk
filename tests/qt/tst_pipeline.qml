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
            pipeline: "Конвейер",
            pipeAll: "Все",
            pipeStatuses: "Все статусы",
            pipeSearch: "Поиск",
            pipeOlder: "Сначала старые",
            pipeNewer: "Сначала недавние",
            pipeHideQueue: "Свернуть очередь",
            pipeModelPlanned: "Запланированная модель",
            pipeModelUsed: "Модель запуска",
            pipeMoreStages: "Ещё {count}",
            pipeStages: "Все этапы",
            pipeCurrent: "К текущему этапу",
            pipeCurrentShort: "Текущий",
            pipeFailed: "Ошибка",
            pipeStopped: "Остановлен",
            clear: "Очистить",
            pipeWaiting: "Ждут вас",
            pipeStops: "Остановлены",
            pipeFinished: "Завершены",
            project: "Проект",
            reload: "Обновить",
            pipeCommand: "Команда",
            pipeYou: "Вы",
            pipeNoInfo: "Нет данных",
            pipeStopMoment: "Остановка {time}",
            pipeAutoRetry: "Повтор с {time}. {reason}",
            pipeAutoRetryRuntime: "Проверьте привязку",
            pipeAutoRetryModel: "Модель недоступна",
            pipeAutoRetryProvider: "Ошибка провайдера",
            pipeAutoRetryFailed: "Ошибка разбора",
            defaults: "По умолчанию",
            fast: "Быстрая",
            ultrafast: "Сверхбыстрая",
            working: "В работе",
            pipePending: "Впереди",
            pipePassed: "Пройден",
            pipeRemoving: "Сносим стенд…",
            agent: "Агент"
        })
    }

    Component {
        id: queueHeader
        Pipeline.PipelineHeader {
            width: 360
        }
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

    Component {
        id: resultPane
        ResultPane {}
    }

    component ResultPane: QtObject {
        property var feed
        property var panel
        property var labels
        property var fmt
        property var row
        property real headingInset: 0
        property real inset: 0
    }

    Component {
        id: stageResult
        Pipeline.StageResult {}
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
    Channel { id: runners }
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
    State.TaskRuns {
        id: runs
        reader: Channel {}
        watcher: watch
        port: 1
        pipeline: feed
        bySource: false
        active: feed.active && feed.online
    }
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
                    readonly property var markdown: ({documentHtml: text => text})
                    readonly property var readers: ({
                        pipeCard: card,
                        pipeDoc: document,
                        pipeLog: activity,
                        pipeDiscussion: conversation,
                        pipeRunners: runners,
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
            view.showModels = true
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

            writer.runnerRetries = []
            compare(jobs.busy, false)
            compare(watch.last, null)
        }

        // Момент отказа остаётся при истечении отсрочки и при смене дня.
        // Неподтверждённое время старого журнала не показываем как точное.
        function test_stopNotice() {
            const since = "2026-10-11T13:06:45Z"
            const until = fmt.now + 86400000
            const retry = { reason: "provider", until }
            const stall = { outcome: "failed", since, arbiterRetry: retry }
            const local = Qt.formatDateTime(new Date(since), "dd.MM.yyyy hh:mm:ss")
            const next = Qt.formatDateTime(new Date(until), "dd.MM.yyyy hh:mm:ss")

            compare(fmt.stopNotice(null), "")
            compare(fmt.stopNotice({ since }), "")
            compare(fmt.stopNotice({ outcome: "failed", since: "?" }), "")
            compare(fmt.stopNotice(stall), "Остановка " + local + "\nПовтор с " + next + ". Ошибка провайдера")
            // Ручная остановка, история и доступ только для чтения не обещают повтор.
            compare(fmt.stopNotice(stall, false), "Остановка " + local)
            retry.reason = "runtime"
            compare(fmt.retryNotice(retry), "Повтор с " + next + ". Проверьте привязку")
            retry.until = fmt.now
            compare(fmt.retryNotice(retry), "")
            compare(fmt.stopNotice(stall), "Остановка " + local)
        }

        // Ручная остановка не обещает авторазбор на вкладке результата:
        // срок скрыт, пока задача остановлена человеком, и возвращается
        // после возврата в обычный режим.
        function test_resultStopNotice() {
            const until = fmt.now + 86400000
            const stall = {
                outcome: "failed",
                since: "2026-10-11T13:06:45Z",
                title: "TESTS — не удалось записать файлы",
                arbiterRetry: { reason: "provider", until }
            }
            feed.loadCard(feed.owner)
            card.received({
                card: {
                    nodes: [stage("build", "tests"), stage("gate_accept", "report")],
                    current: "build",
                    live: false,
                    command: "route",
                    stall
                }
            })
            // Словарь результата не относится к сценарию: пустые значения
            // только заглушают надписи, которых нет в тестовом fmt.labels.
            const labels = Object.assign({}, fmt.labels, {
                editorFiles: "", found: "{current} из {total}", loading: "", more: "",
                pipeArbiter: "", pipeBlocking: "", pipeChecks: "", pipeCurrentAction: "",
                pipeDeferred: "", pipeDenied: "", pipeDuration: "", pipeEmptyResult: "",
                pipeFindings: "", pipeHistory: "", pipeJournal: "", pipeMaterials: "",
                pipeMissingRepo: "{repo}", pipeMoreFindings: "{n}", pipeNoChanges: "",
                pipeNoDocument: "", pipeReviewed: "", pipeRunDetails: "", pipeRunnerTab: "",
                pipeStartedAt: "", pipeSummary: "", pipeTokens: "", usageProvider: ""
            })
            const pane = createTemporaryObject(resultPane, screen, {
                feed,
                panel: { feed, style: fmt, labels, writer: { reason() {} }, ask() {} },
                labels,
                fmt,
                row: { manual: true }
            })
            const page = createTemporaryObject(stageResult, screen, { pane })
            const notice = findChild(page, "pipeline-stop-notice")
            const local = Qt.formatDateTime(new Date(stall.since), "dd.MM.yyyy hh:mm:ss")

            verify(notice)
            compare(page.retryVisible, false)
            compare(notice.text, "Остановка " + local)
            pane.row = { manual: false }
            compare(page.retryVisible, true)
            verify(notice.text.includes("Повтор с"))
        }

        // Первая запись узла иногда повторяет ошибку с другой разбивкой
        // на абзацы. Подробности должны сохранить источник и все ответы.
        function test_reviewText() {
            const stall = {
                stage: "TESTS",
                title: "TESTS — не удалось записать файлы",
                detail: "ошибка\nфайл",
                comment: "ответ"
            }
            const evidence = "ошибка\n\nфайл\n\nисточник"
            const messages = [
                {
                    author: "node",
                    text: evidence
                },
                {
                    author: "arbiter",
                    text: "Разберу"
                },
                {
                    author: "human",
                    text: "ответ"
                }
            ]
            const body = {
                messages,
                result: {technicalDetails: stall.detail}
            }
            const result = fmt.reviewText(stall, body, "ответ")

            compare(fmt.stopTitle(stall), "Не удалось записать файлы")
            compare(fmt.stopTitle({
                stage: "TEST",
                title: stall.title
            }), stall.title)
            compare(result.evidence, evidence)
            compare(result.count, 1)
            compare(result.messages, messages.slice(1))
            compare(fmt.reviewText(null, {messages}, "").messages, messages)
            compare(fmt.reviewText(null, {messages}, evidence).messages, messages.slice(1))
            body.result.technicalDetails = "ошибка\n\nфайл"
            compare(fmt.reviewText(stall, body, "ответ").count, 1)
            messages[0].text = "другая ошибка"
            compare(fmt.reviewText(stall, body, "ответ").messages, messages)
            compare(fmt.reviewText(stall, null, "").evidence, "ошибка\nфайл\n\nответ")
        }

        // При активном арбитре обычная запись заблокирована. Остановить
        // можно только подтверждённый разбор из его текущего обсуждения.
        function test_readingOperation() {
            const stopped = gate("failure")
            stopped.card.command = "arbiter"
            const reading = {
                id: "discussion",
                state: "analyzing",
                readingId: "operation"
            }
            feed.loadCard(Object.assign({}, feed.owner, {arbitrating: true}))
            card.received(stopped)
            compare(feed.tab, "arbiter")
            conversation.received({discussion: reading})
            verify(!feed.writable && feed.canStopArbiter)
            feed.show("result")
            verify(!feed.canStopArbiter)

            for (const change of [{readingId: ""}, {readOnly: true}, {state: "applying"}]) {
                feed.show("arbiter")
                conversation.received({discussion: Object.assign({}, reading, change)})
                verify(!feed.canStopArbiter)
            }
            feed.openHistory("previous")
            conversation.received({discussion: reading})
            verify(!feed.canStopArbiter)
            feed.show("result")
            feed.show("arbiter")
            conversation.received({discussion: reading})
            verify(feed.canStopArbiter)
            feed.desk.connected = false
            verify(!feed.canStopArbiter)
        }

        // Выбор в шапке окна обходит нажатие фильтра в самой очереди.
        // Выбранный статус виден сразу, а числа в меню учитывают фильтр проекта.
        function test_topBarGroup() {
            const panel = {
                width: 360,
                labels: fmt.labels,
                style: fmt,
                view,
                feed
            }
            const header = createTemporaryObject(queueHeader, screen, {panel})
            const statuses = findChild(header, "pipeline-status")
            compare(statuses.displayText, "Все статусы")
            compare(statuses.items.map(item => item.label.split("   ").pop()), ["5", "2", "1", "1", "1"])
            view.reset("finished")
            compare(statuses.displayText, "Завершены")
            view.project = "old"
            compare(statuses.items[0].label, "Все   2")
            tryVerify(() => !statuses.contentItem.truncated)
            view.reset()
            compare(statuses.value, "all")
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

        // Профиль или сохранённый выбор показываем до запуска. Позднее
        // скорость берём только у самого процесса, даже при смене исполнителя.
        function test_stageModel() {
            const policy = {
                family: "Test",
                version: "2.0",
                speed: "fast"
            }
            const runner = {
                primary: "worker",
                models: {worker: policy}
            }
            const node = {
                kind: "agent",
                status: "pending",
                runner
            }

            compare(fmt.stageModel(node).name, "Test 2.0")
            verify(fmt.stageModel(node).planned)
            compare(fmt.stageModel(node).boost, "Быстрая")
            policy.version = "latest"
            compare(fmt.stageModel(node).name, "Test")
            policy.family = "default"
            compare(fmt.stageModel(node).name, "По умолчанию")
            policy.exact = "next"
            compare(fmt.stageModel(node).name, "next")
            policy.label = "Next model"
            compare(fmt.stageModel(node).name, "Next model")

            node.status = "run"
            verify(!fmt.stageModel(node).planned)
            compare(fmt.stageModel(node).name, "Нет данных")
            compare(fmt.stageModel(node).boost, "")
            runner.actual = "backup"
            compare(fmt.stageModel(node).name, "Нет данных")
            compare(fmt.stageModel(node).boost, "")
            runner.model = "current"
            for (const speed of ["standard", "high", "", null]) {
                runner.speed = speed
                compare(fmt.stageModel(node).name, "current")
                compare(fmt.stageModel(node).boost, "")
            }
            runner.speed = "ultrafast"
            compare(fmt.stageModel(node).boost, "Сверхбыстрая")
            node.kind = "code"
            compare(fmt.stageModel(node), null)
            node.kind = "human"
            compare(fmt.stageModel(node), null)
        }

        // Даже на узкой ячейке обрезается только текст. Полная подпись
        // доступна в подсказке и экранному диктору вместе с точной скоростью.
        function test_longStageModel() {
            const model = "Model-2026-long-name-for-the-running-stage"
            const node = {
                id: "review",
                label: "Ревью",
                kind: "agent",
                status: "run",
                point: [0, 0],
                runner: {
                    primary: "first",
                    actual: "other",
                    model,
                    speed: "ultrafast"
                }
            }

            feed.loadCard(feed.owner)
            card.received({card: {
                current: node.id,
                live: true,
                nodes: [node],
                edges: []
            }})
            const graph = createTemporaryObject(runDiagram, screen, {
                width: Skin.sizes.pipelineStep + 2 * Skin.space.sidebar,
                panel: {
                    feed,
                    view,
                    style: fmt
                }
            })
            const step = findChild(graph, "pipeline-step-review")
            const logo = findChild(step, "pipeline-step-review-provider")
            const caption = findChild(step, "pipeline-step-review-caption")
            const bolt = findChild(step, "pipeline-step-review-boost")

            tryCompare(caption, "truncated", true)
            compare(caption.text, model)
            compare(logo.provider, "other")
            verify(logo.visible && bolt.visible)
            verify(logo.x + logo.width < caption.x)
            verify(caption.x + caption.width < bolt.x)
            verify(bolt.mapToItem(step, bolt.width, 0).x <= step.width)
            verify(step.Accessible.name.includes(model))
            verify(step.Accessible.name.includes("Other"))
            verify(step.Accessible.name.includes("Сверхбыстрая"))
            verify(step.Accessible.name.includes("Модель запуска"))

            const before = step.height
            const width = step.width
            view.showModels = false
            tryCompare(caption, "visible", false)
            tryVerify(() => step.height < before)
            compare(step.width, width)
            verify(step.Accessible.name.includes(model))
            view.showModels = true
            tryCompare(step, "height", before)
            verify(caption.visible && bolt.visible)
        }

        // Боковая группа открывает всю карту. При просмотре далёкого шага
        // метка остановки остаётся доступной и возвращает к текущему узлу.
        function test_foldedRoute() {
            const nodes = Array.from({length: 11}, (_, index) => ({
                id: "n" + index,
                label: "Шаг " + index,
                kind: "agent",
                status: index === 5 ? "stall" : index < 5 ? "done" : "pending",
                runner: {
                    primary: "first",
                    models: {first: {label: "Next"}}
                }
            }))
            feed.loadCard(feed.owner)
            card.received({card: {
                current: "n5",
                nodes,
                edges: [],
                live: false
            }})

            let maps = 0
            const graph = createTemporaryObject(runDiagram, screen, {
                panel: {
                    feed,
                    view,
                    style: fmt,
                    expand() {
                        maps++
                    }
                }
            })
            const current = findChild(graph, "pipeline-step-n5")
            const first = findChild(graph, "pipeline-fold-0")
            const last = findChild(graph, "pipeline-fold-10")
            verify(current.visible && current.active)
            verify(first.visible && last.visible)
            compare(first.title, "Ещё " + graph.range.first)
            compare(last.title, "Ещё " + (nodes.length - graph.range.end))
            tryVerify(() => Math.abs(graph.contentWidth - graph.width) < 1)
            mouseClick(first)
            compare(maps, 1)

            feed.choose("n10")
            tryCompare(current, "visible", false)
            verify(first.active)
            compare(first.title, "Ошибка")
            const selected = findChild(graph, "pipeline-step-n10")
            verify(selected.visible && selected.selected)
            verify(selected.Accessible.name.includes("Запланированная модель"))
            verify(selected.Accessible.name.includes("Next"))
            mouseClick(first)
            tryCompare(current, "visible", true)
            verify(feed.following)
            compare(maps, 1)

            graph.width = Skin.limits.form - 1
            tryCompare(graph, "focusIndex", 5)
            tryVerify(() => graph.contentX > 0 && graph.contentX <= current.x
                && current.x + current.width <= graph.contentX + graph.width)
            compare(graph.range.end, nodes.length)
            selected.forceActiveFocus(Qt.TabFocusReason)
            tryVerify(() => selected.x + selected.width <= graph.contentX + graph.width)
            verify(feed.following)
            first.forceActiveFocus(Qt.BacktabFocusReason)
            tryCompare(graph, "contentX", 0)
            current.forceActiveFocus(Qt.TabFocusReason)
            tryVerify(() => graph.contentX > 0)
            graph.width = screen.width / Screen.devicePixelRatio
            tryCompare(graph, "contentX", 0)
        }

        // У завершённого прогона во время сноса работает один ромб.
        // Исходный граф и зелёные статусы пройденных шагов не переписываются.
        function test_removalAfterCompletion() {
            const row = Object.assign({}, feed.owner, {
                terminal: true,
                state: "completed"
            })
            const closed = {
                terminal: "completed",
                closure: {kind: "down"},
                command: "",
                revision: "finished",
                live: false,
                current: "ship",
                nodes: [{
                    id: "sandbox",
                    kind: "code",
                    point: [0, 0],
                    label: "Песочница",
                    status: "done"
                }, {
                    id: "ship",
                    kind: "agent",
                    stage: "SHIP",
                    point: [1, 0],
                    label: "Публикация",
                    status: "done"
                }],
                edges: [{
                    from: "sandbox",
                    to: "ship",
                    label: "готов"
                }]
            }

            feed.select(row)
            card.received({card: closed})
            feed.show("runners")
            verify(feed.editor.closed)
            verify(!runners.last)
            verify(feed.canClose)
            const graph = createTemporaryObject(runDiagram, screen, {
                panel: {
                    feed,
                    style: fmt
                }
            })

            verify(writer.submit(feed.address("down")))
            verify(!writer.submit(feed.address("down")))
            verify(feed.removing)
            verify(!feed.canClose)
            compare(graph.nodes[0].label, fmt.labels.pipeRemoving)
            compare(graph.card.edges[0].label, "")
            compare(closed.nodes[0].status, "done")
            verify(findChild(graph, "pipeline-step-sandbox").working)
            verify(!findChild(graph, "pipeline-step-ship").working)
            checkMotion(true)
            Skin.appearance = Object.assign({}, Skin.options.defaults, {motion: 0})
            checkMotion(false)

            feed.select(Object.assign({}, row, {attempt: "another"}))
            card.received({card: closed})
            verify(!feed.removing)
            verify(!findChild(graph, "pipeline-step-sandbox").working)
            feed.select(row)
            card.received({card: closed})
            verify(feed.removing)
            write.received({error: "offline"})
            verify(!feed.removing)
            compare(graph.nodes[0].label, "Песочница")
            compare(graph.card.edges[0].label, "готов")
            verify(!findChild(graph, "pipeline-step-sandbox").working)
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

        // Ворота, прошедший и будущий узлы живут в одной попытке.
        // Каталог не должен открываться до выбора конкретного агента.
        function runnerCard() {
            const state = gate()
            state.card.nodes.push({
                id: "plan",
                label: "План",
                stage: "PLAN_AGENT",
                kind: "agent",
                status: "done"
            }, {
                id: "ship",
                label: "Публикация",
                stage: "SHIP",
                kind: "agent",
                status: "pending"
            })
            feed.refresh()
            queue.received({rows: jobsList()})
            card.received(state)
            feed.show("runners")
            verify(!runners.last)
            feed.choose("plan", true)
            compare(runners.last.target, "plan")
            compare(runners.last.key, "PLAN_AGENT")
            return state
        }

        function settings(revision = 3) {
            return {
                revision,
                provider: "worker",
                catalogRevision: "catalog",
                nextId: "save-" + revision,
                withSpeed: true,
                inherited: {
                    primary: "worker",
                    model: "full",
                    effort: "high",
                    speed: "standard"
                },
                models: [{
                    id: "full",
                    aliases: ["stable"],
                    efforts: ["", "high"],
                    speedModes: ["standard", "fast"]
                }, {
                    id: "small",
                    efforts: ["", "low"],
                    speedModes: ["standard"]
                }],
                selection: {
                    parametersFor: "worker",
                    primary: null,
                    model: null,
                    effort: null,
                    speed: "fast"
                }
            }
        }

        // Поля профиля независимы. Не отдаём несовместимую связку
        // и не превращаем явное пустое усилие в наследование.
        function test_runnerCompatibility() {
            const state = runnerCard()
            const editor = feed.editor
            const count = write.count
            runners.received({
                settings: settings(),
                runners: ["worker"]
            })
            verify(editor.editable)
            editor.update("model", "small")
            compare(editor.conflict, "pipeRunnerBadEffort")
            editor.update("effort", "")
            compare(editor.conflict, "pipeRunnerBadSpeed")
            compare(write.count, count)
            const calls = runners.count
            feed.refresh()
            queue.received({rows: jobsList()})
            card.received(state)
            compare(runners.count, calls)
            compare(editor.draft.model, "small")

            editor.update("speed", null)
            compare(write.count, count + 1)
            const change = write.last.change
            compare(change.mode, "next")
            compare(change.selection.model, "small")
            compare(change.selection.effort, "")
            compare(change.selection.speed, null)
            compare(change.expectedRevision, 3)
            verify(!editor.editable)
            feed.choose("ship")
            compare(feed.tab, "runners")
            verify(!editor.draft)
            write.received({error: "pipeRunnerChanged"})
            verify(!editor.error)
            queue.received({rows: jobsList()})
            card.received(state)
            compare(runners.last.target, "ship")
            runners.received({settings: settings()})
            compare(editor.draft.model, null)
        }

        // Недоступный каталог оставляет сохранённые значения в форме.
        // Другой исполнитель получает свои параметры без переноса чужой скорости.
        function test_runnerMissingCatalog() {
            runnerCard()
            const editor = feed.editor
            const original = settings()
            original.models = null
            original.selection.model = "former"
            runners.received({
                settings: original,
                runners: ["worker", "other"],
                error: "pipeRunnerNoCatalog"
            })
            verify(editor.canPick)
            verify(!editor.editable)
            compare(editor.draft.model, "former")
            compare(editor.models.length, 0)
            editor.pick("other")
            compare(write.last.target, "plan")
            const selection = write.last.change.selection
            compare(selection.primary, "other")
            compare(selection.parametersFor, "other")
            compare(selection.effort, null)
            compare(selection.model, null)
            compare(selection.speed, null)
            compare(write.last.change.catalogRevision, "")
            verify(!editor.catalog)
        }

        // Алиас разрешает модель и усилие. Ускорение требует точного
        // идентификатора модели и поддержки нового протокола.
        function test_runnerSpeedModes() {
            runnerCard()
            const editor = feed.editor
            const alias = settings()
            alias.selection.model = "stable"
            runners.received({settings: alias})
            compare(editor.entry.id, "full")
            compare(editor.speeds, ["standard"])
            compare(editor.conflict, "pipeRunnerBadSpeed")

            editor.load(true)
            const legacy = settings()
            legacy.withSpeed = false
            legacy.selection.speed = null
            runners.received({settings: legacy})
            compare(editor.speeds.length, 0)
            verify(editor.editable)
            editor.update("effort", "")
            compare(write.last.change.withSpeed, false)
        }

        // Запоздалое чтение не возвращает в форму параметры уже
        // остановленного процесса и не разрешает его перезапуск.
        function test_runnerEpoch() {
            const state = runnerCard()
            const row = Object.assign({}, feed.owner, {live: true})
            const editor = feed.editor
            const count = write.count
            const current = {
                id: "running",
                epoch: 5
            }
            const plan = {
                status: "run",
                runner: {attempts: [current, {id: "legacy"}]}
            }
            const live = Object.assign({}, state.card, {
                live: true,
                command: "stop",
                nodes: state.card.nodes.map(item => item.id === "plan" ? Object.assign({}, item, plan) : item)
            })
            feed.loadCard(row)
            card.received({card: live})
            const previous = settings()
            previous.actual = {
                run: {
                    id: "old",
                    epoch: 4
                }
            }
            runners.received({settings: previous})
            compare(editor.latest.epoch, 5)
            verify(editor.outdated)
            verify(!editor.restartable)
            editor.save("restart")
            compare(write.count, count)

            editor.load(true)
            const fresh = settings(4)
            fresh.actual = {run: current}
            runners.received({settings: fresh})
            verify(editor.restartable)
            editor.save("restart")
            compare(write.count, count + 1)
            compare(write.last.change.expectedRun, current)
        }

        // Новый снимок не является согласием на повтор. Человек
        // должен явно отправить сохранённый черновик с новой ревизией.
        function test_runnerConflict() {
            const state = runnerCard()
            const editor = feed.editor
            const count = write.count
            runners.received({settings: settings()})
            editor.update("speed", "standard")
            write.received({error: "pipeRunnerChanged"})
            queue.received({rows: jobsList()})
            card.received(state)
            verify(!editor.editable)
            editor.retry()
            compare(runners.last.provider, "worker")
            runners.received({settings: settings(5)})
            compare(write.count, count + 1)
            verify(editor.dirty)
            compare(editor.draft.speed, "standard")
            editor.retry()
            compare(write.count, count + 2)
            compare(write.last.change.expectedRevision, 5)
            compare(write.last.change.requestId, "save-5")
        }

        // Если подтверждение не прочитано, повтор не получает новый
        // идентификатор даже после ухода на соседний узел и обратно.
        function test_runnerReceipt() {
            const state = runnerCard()
            const editor = feed.editor
            runners.received({settings: settings()})
            editor.update("effort", "")
            const change = write.last.change
            const count = write.count
            write.received({
                error: "pipeRunnerUnknown",
                retry: change
            })
            queue.received({rows: jobsList()})
            card.received(state)
            verify(editor.uncertain)
            verify(!editor.canPick)
            feed.choose("ship")
            verify(!editor.uncertain)
            feed.choose("plan")
            compare(runners.last.change, change)
            runners.received({
                settings: settings(),
                error: "pipeRunnerUnknown",
                retry: change
            })
            verify(editor.uncertain)
            compare(write.count, count)
            editor.retry()
            compare(write.count, count + 1)
            compare(write.last.change, change)
            const saved = settings(4)
            saved.selection = change.selection
            write.received({
                settings: saved,
                notice: "pipeRunnerSaved"
            })
            verify(!editor.uncertain)
            verify(!editor.dirty)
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
