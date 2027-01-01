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
            pipeResult: "Результат",
            pipeChanges: "Изменения",
            pipeJournal: "Журнал",
            pipeRoute: "Маршрут",
            pipeWork: "Работа этапов",
            pipeWaitTime: "Время ожидания",
            pipeLive: "Действия",
            pipeLogTail: "События",
            pipeNoEvents: "Нет событий",
            pipeRunnerTab: "Настроить исполнителей",
            pipeRunners: "Исполнители",
            loading: "Загрузка",
            noMatch: "Не найдено",
            pipeEmpty: "Очередь пуста",
            pipeSeconds: "{n} с",
            pipeOlder: "Сначала старые",
            pipeNewer: "Сначала недавние",
            pipeHideQueue: "Свернуть очередь",
            boardReset: "Сбросить фильтры",
            pipeModelPlanned: "Запланированная модель",
            pipeModelUsed: "Модель запуска",
            pipeMoreStages: "Ещё {count}",
            pipeStages: "Все этапы",
            pipeCurrent: "К текущему этапу",
            pipeCurrentShort: "Текущий",
            pipeStagePosition: "Этап {current} из {total}",
            pipeCycle: "Цикл {current} из {total}",
            pipeFailed: "Ошибка",
            pipeStopped: "Остановлен",
            pipeStopUnconfirmed: "Остановка не подтверждена",
            pipePaused: "Приостановлен",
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
        id: queueView
        Pipeline.PipelineQueue {
            width: 360
            height: 480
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

    Component {
        id: runTabs
        Pipeline.RunTabs {
            width: 580
            height: 48
        }
    }

    Component {
        id: runJournal
        Pipeline.RunJournal {
            width: 330
            height: 185
        }
    }

    Component {
        id: fullRoute
        Route.RouteDiagram {
            width: 420
            height: 190
            style: fmt
            focusID: "one"
            prefix: "map-"
            expanded: true
        }
    }

    component ResultPane: Item {
        width: screen.width
        height: screen.height
        property var feed
        property var panel
        property var labels
        property var fmt
        property var row
        property real headingInset: 0
        property real inset: 0
        property string elapsed: ""
        property bool retryAuto: false
        property bool reviewDelayed: false
        property bool rebind: false
        property var retry: null
        readonly property alias page: result
        Pipeline.StageResult {
            id: result
            anchors.fill: parent
            pane: parent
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

        function readingPane() {
            return {
                feed,
                panel: {
                    labels: fmt.labels,
                    writer
                },
                fmt,
                labels: fmt.labels,
                headingInset: 15,
                readingInset: 15,
                inset: 10,
                small: false
            }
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
            failOnWarning(/.*/)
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
            const pane = openResult(true)
            const page = pane.page
            const notice = findChild(page, "pipeline-stop-notice")
            const local = Qt.formatDateTime(new Date(stall.since), "dd.MM.yyyy hh:mm:ss")

            verify(notice)
            compare(page.retryVisible, false)
            compare(notice.text, "Остановка " + local)
            pane.row = {manual: false}
            compare(page.retryVisible, true)
            verify(notice.text.includes("Повтор с"))
        }

        // Результат показываем с настоящими каналами карточки. Пустые значения
        // заглушают надписи, которых нет в тестовом fmt.labels.
        function openResult(manual) {
            const labels = Object.assign({}, fmt.labels, {
                editorFiles: "",
                found: "{current} из {total}",
                offline: "Нет ответа от сервера.",
                more: "",
                pipeArbiter: "",
                pipeBlocking: "",
                pipeChecks: "Проверки",
                pipeCurrentAction: "Сейчас в работе",
                pipeDeferred: "",
                pipeDenied: "",
                pipeDuration: "",
                pipeEmptyResult: "",
                pipeFindings: "",
                pipeHistory: "",
                pipeMaterials: "",
                pipeMissingRepo: "{repo}",
                pipeMoreFindings: "{n}",
                pipeNoChanges: "",
                pipeNoDocument: "",
                pipeReviewed: "",
                pipeRunDetails: "Сведения об этапе",
                pipeStartedAt: "",
                pipeSummary: "",
                pipeTokens: "",
                usageProvider: "",
                pipePublicationPending: "",
                pipeAutoRetryNow: "",
                pipeRebind: ""
            })
            const panel = {
                feed,
                style: fmt,
                labels,
                writer
            }
            return createTemporaryObject(resultPane, screen, {
                feed,
                panel,
                labels,
                fmt,
                row: {manual}
            })
        }

        // Если проверка не оставила отдельного документа, в центре виден
        // её итог. Ручная пауза следующего этапа отличается от ошибки.
        function test_stageOutcome() {
            failOnWarning(/.*/)
            feed.loadCard(feed.owner)
            card.received({card: {
                current: "build",
                command: "resume",
                live: false,
                edges: [],
                nodes: [
                    {
                        id: "check",
                        kind: "code",
                        label: "Проверки",
                        status: "done",
                        dur: 48
                    },
                    {
                        id: "build",
                        kind: "code",
                        label: "Сборка",
                        status: "paused"
                    }
                ]
            }})
            const pane = openResult(true)
            const outcome = findChild(pane.page, "pipeline-stage-outcome")
            const duration = findChild(pane.page, "pipeline-check-duration-check")
            const graph = createTemporaryObject(runDiagram, screen, {
                panel: {
                    feed,
                    view,
                    style: fmt
                }
            })
            const step = findChild(graph, "pipeline-step-build")

            compare(step.symbol, "pause")
            verify(!step.failed)
            compare(fmt.outcomeIcon("fail"), "close")
            compare(outcome.text, "Приостановлен")
            feed.choose("check")
            tryVerify(() => outcome.visible)
            compare(outcome.text, "Пройден · 48 с")
            compare(duration.text, "48 с")
        }

        // Читаем сведения под текущими действиями. От первого ожидания до
        // восстановления сети и смены числа строк ни одна кнопка не уезжает.
        function test_liveResult() {
            failOnWarning(/.*/)
            feed.loadCard(feed.owner)
            card.received({card: {
                revision: "running",
                current: "build",
                live: true,
                command: "stop",
                nodes: [
                    {
                        id: "build",
                        kind: "agent",
                        label: "Разработка",
                        status: "run"
                    },
                    {
                        id: "check",
                        kind: "code",
                        label: "Проверки",
                        status: "pending"
                    }
                ]
            }})
            const pane = openResult(false)
            pane.width = 280
            const page = pane.page
            const journal = findChild(page, "pipeline-show-journal")
            const checks = findChild(page, "pipeline-check-check")
            const problem = findChild(page, "pipeline-activity-problem")
            const coordinates = () => [journal, checks].map(item => item.mapToItem(page, 0, 0).y)
            const receive = actions => activity.received({journal: {live: {actions}}})
            const wide = {desc: "Подготовка приложения к проверке ".repeat(10)}
            tryVerify(() => problem.visible && feed.activity.busy && checks.width > 0)
            waitForRendering(page)
            const expected = coordinates()

            for (const actions of [[], [wide], [wide, wide], [wide, wide, wide], [{name: "Готово"}]]) {
                feed.loadExtras()
                receive(actions)
                waitForRendering(page)
                compare(coordinates(), expected)
                if (actions.length) {
                    const last = findChild(page, "pipeline-activity-" + (actions.length - 1))
                    verify(last.visible)
                    compare(last.maximumLineCount, 4 - actions.length)
                    verify(last.y + last.height <= last.parent.parent.height)
                }
            }

            feed.loadExtras()
            activity.received({error: "offline"})
            waitForRendering(page)
            verify(problem.visible)
            compare(coordinates(), expected)
            problem.again()
            verify(feed.activity.busy)
            receive([{name: "Чтение"}])
            waitForRendering(page)
            verify(!problem.visible)
            compare(coordinates(), expected)
            journal.clicked()
            compare(feed.tab, "journal")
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

        function queueRows(waiting = 0) {
            return Array.from({length: 40}, (_, i) => Object.assign(
                run(String(i + 1), i < waiting ? "waiting" : "running", "Задача " + i, fmt.now - i * 1000), {
                    since: "",
                    state: "running",
                    stage: ""
                }))
        }

        // Очередь получает настоящий снимок, затем ждём, пока ListView
        // разложит строки. Граф при первом открытии уже загружен.
        function openQueue(rows) {
            failOnWarning(/.*/)
            feed.refresh()
            queue.received({rows})
            card.received(gate())
            const panel = {
                labels: fmt.labels,
                width: 360,
                style: fmt,
                view,
                feed,
                writer,
                split: false,
                showing: false,
                host: {context: {catalog: view.catalog}}
            }
            const pane = createTemporaryObject(queueView, screen, {panel})
            const list = findChild(pane, "section-list")
            tryVerify(() => list.height > 0 && list.count === rows.length)
            return list
        }

        // Сворачивание касается только списка. Фильтр раскрывает совпадения,
        // а выбранная попытка и размер группы сохраняются при обновлении.
        function test_queueCollapse() {
            const rows = queueRows(3)
            const list = openQueue(rows)
            waitForRendering(list)
            const group = findChild(list, "pipeline-group-waiting")
            const key = view.key(view.selected)

            verify(group && group.enabled)
            compare(group.count, 3)
            group.clicked()
            tryVerify(() => group.collapsed && list.itemAtIndex(0).height === 0)
            waitForRendering(list)
            compare(view.key(view.selected), key)
            compare(view.count("waiting"), 3)

            feed.refresh()
            queue.received({rows: queueRows(4)})
            card.received(gate())
            tryCompare(group, "count", 4)
            waitForRendering(list)
            verify(group.collapsed)
            compare(view.key(view.selected), key)

            view.search = "Задача 0"
            tryCompare(list, "count", 1)
            tryVerify(() => list.itemAtIndex(0).height > 0)
            waitForRendering(list)
            view.search = ""
            tryVerify(() => list.itemAtIndex(0).height === 0)
            waitForRendering(list)
            findChild(list, "pipeline-group-waiting").clicked()
            tryCompare(list, "count", rows.length)
            tryVerify(() => list.itemAtIndex(0).height > 0)
            waitForRendering(list)
        }

        // Пока Qt только начал раскладывать длинную выдачу, поиск и
        // сворачивание могут оставить от целой секции одну строку.
        function test_queueQuickFilter() {
            const list = openQueue(queueRows(18))

            for (const search of ["Задача 29", "", "Задача 9", "", "Задача 0"]) {
                view.search = search
                list.forceLayout()
                compare(list.count, search ? 1 : 40)
            }
            waitForRendering(list)
            tryVerify(() => list.itemAtIndex(0)?.rowData.title === "Задача 0")
        }

        // Строка должна остаться в том же месте уже при обновлении очереди,
        // пока граф ещё в пути. Следим и за промежуточными сбросами contentY.
        function test_queueRefresh() {
            const rows = queueRows()
            const list = openQueue(rows)
            list.positionViewAtIndex(12, ListView.Beginning)
            list.contentY += 11
            waitForRendering(list)
            const first = list.itemAtIndex(12)
            const offsets = []
            list.contentYChanged.connect(() => offsets.push(list.contentY - list.originY))
            const changed = rows.slice()
            changed[12] = Object.assign({}, rows[12], {title: "Уточнение"})

            feed.refresh()
            queue.received({rows: changed})
            waitForRendering(list)
            compare(list.itemAtIndex(12), first)
            compare(first.rowData.title, "Уточнение")
            compare(offsets, [])
            verify(feed.graph.busy)
            card.received(gate())

            changed[31] = Object.assign({}, rows[31], {group: "waiting"})
            feed.refresh()
            queue.received({rows: changed.slice()})
            waitForRendering(list)
            compare(list.itemAtIndex(13), first)
            fuzzyCompare(list.contentY - first.y, 11, 1)
            card.received(gate())

            changed[31] = Object.assign({}, rows[31], {group: "finished"})
            feed.refresh()
            queue.received({rows: changed.slice()})
            waitForRendering(list)
            compare(list.itemAtIndex(12), first)
            fuzzyCompare(list.contentY - first.y, 11, 1)

            view.search = "Уточнение"
            tryCompare(list, "count", 1)
            verify(list.atYBeginning)
        }

        // Если перед первой видимой задачей появилась ещё одна, подпись
        // группы переходит к ней. Верхняя задача остаётся на тех же пикселях.
        function test_queueHeader() {
            const rows = queueRows(10)
            const list = openQueue(rows)
            list.positionViewAtIndex(10, ListView.Beginning)
            waitForRendering(list)
            const row = list.itemAtIndex(10)
            const extra = Object.assign({}, rows[10], {
                id: "100",
                updated: fmt.now
            })

            for (const offset of [7, -12]) {
                list.contentY = row.y + offset
                for (const batch of [[extra].concat(rows), rows]) {
                    feed.refresh()
                    queue.received({rows: batch})
                    waitForRendering(list)
                    compare(row.rowData.id, rows[10].id)
                    fuzzyCompare(list.contentY - row.y, offset, 1)
                    card.received(gate())
                }
            }
        }

        // Если у карточки с длинным названием виден только нижний край,
        // укороченное название не должно затянуть под него следующую задачу.
        function test_queueShorterTitle() {
            const rows = queueRows()
            const initial = rows.slice()
            initial[10] = Object.assign({}, rows[10], {title: "Длинное название ".repeat(9)})
            const list = openQueue(initial)
            list.positionViewAtIndex(10, ListView.Beginning)
            waitForRendering(list)
            const first = list.itemAtIndex(10)
            const height = first.height
            list.contentY = first.y + height - 10
            const second = list.itemAtIndex(11)
            fuzzyCompare(second.y - list.contentY, 10, 1)

            feed.refresh()
            queue.received({rows})
            waitForRendering(list)
            verify(first.height < height - 10)
            compare(list.itemAtIndex(10), first)
            fuzzyCompare(second.y - list.contentY, 10, 1)
        }

        // В пустой выборке во время ожидания списка пользователь может
        // нажать сброс фильтра, не дожидаясь завершения чтения.
        function test_emptyRefresh() {
            const rows = queueRows()
            const list = openQueue(rows)
            view.search = "Нет такой задачи"
            const clear = findChild(screen, "pipeline-empty-action")
            tryVerify(() => clear.visible && clear.height > 0)
            verify(waitForPolish(screen.Window.window))
            const before = clear.mapToItem(screen, 0, 0)
            feed.refresh()
            verify(waitForPolish(screen.Window.window))
            verify(clear.visible)
            compare(clear.mapToItem(screen, 0, 0), before)
            mouseClick(clear)
            compare(view.search, "")
            queue.received({rows})
            compare(list.count, rows.length)
        }

        // После ухода из очереди строка перешла ниже. Позиция хранит
        // номер попытки, поэтому соседний запуск той же задачи её не заменяет.
        function test_queueReturn() {
            const rows = queueRows()
            const list = openQueue(rows)
            list.positionViewAtIndex(15, ListView.Beginning)
            list.contentY += 8
            waitForRendering(list)
            const saved = list.rememberPosition()
            list.resetPosition()

            const extra = Object.assign({}, rows[15], {
                attempt: "second",
                updated: fmt.now + 1
            })
            feed.refresh()
            queue.received({rows: [extra].concat(rows)})
            list.savedPosition = saved
            list.restorePosition()
            waitForRendering(list)
            const restored = list.itemAtIndex(16)
            compare(view.key(restored.rowData), view.key(rows[15]))
            fuzzyCompare(list.contentY - restored.y, 8, 1)
            compare(list.savedPosition, null)
        }

        // Пока загружается состав изменений, соседняя вкладка может
        // находиться под указателем. Её координата должна остаться прежней.
        function test_fileCount() {
            failOnWarning(/.*/)
            const tabs = createTemporaryObject(runTabs, screen, {pane: readingPane()})
            const log = findChild(tabs, "pipeline-tab-journal")
            tryVerify(() => log.x > 0)
            const x = log.x
            const files = Array.from({length: 1024}, (_, i) => ({path: String(i)}))
            diff.received({changes: {files}})
            waitForRendering(tabs)
            compare(findChild(tabs, "pipeline-tab-journal"), log)
            compare(log.x, x)
            compare(findChild(tabs, "pipeline-tab-changes").number, 1024)
        }

        // При сужении окна и переходе с клавиатуры подпись видна целиком.
        // Кнопка исполнителей остаётся справа независимо от прокрутки.
        function test_narrowTabs() {
            failOnWarning(/.*/)
            const run = gate()
            run.card.nodes[0].kind = "agent"
            feed.loadCard(feed.owner)
            card.received(run)
            const tabs = createTemporaryObject(runTabs, screen, {pane: readingPane()})
            const result = findChild(tabs, "pipeline-tab-result")
            const changes = findChild(tabs, "pipeline-tab-changes")
            const log = findChild(tabs, "pipeline-tab-journal")
            const runners = findChild(tabs, "pipeline-tab-runners")
            const left = item => item.mapToItem(tabs, 0, 0).x
            const shown = item => left(item) >= tabs.inset && left(item) + item.width <= left(runners)

            feed.show("changes")
            tryVerify(() => runners.visible && changes.chosen && shown(changes))
            waitForRendering(tabs)
            tabs.width = 225
            waitForRendering(tabs)
            tryVerify(() => left(runners) + runners.width <= tabs.width - tabs.inset)
            tryVerify(() => shown(changes))
            const pinned = left(runners)
            feed.show("journal")
            tryVerify(() => log.chosen && shown(log))
            result.forceActiveFocus(Qt.TabFocusReason)
            tryVerify(() => result.visualFocus && shown(result))
            compare(left(runners), pinned)
            compare(feed.tab, "journal")
            keyClick(Qt.Key_Space)
            tryCompare(feed, "tab", "result")
        }

        // У хвоста событий постоянный размер. Появление нового события
        // вытесняет самое старое, оставляя читаемую строку в том же месте.
        function test_journalTail() {
            failOnWarning(/.*/)
            feed.show("journal")
            const tail = Array.from({length: 12}, (_, i) => ({
                ts: "00:00:" + (i + 10),
                event: "Этап №" + i
            }))
            const action = {
                name: "Проверка",
                status: "running",
                ts: "00:01:00"
            }
            const live = {actions: [action, action]}
            const journal = {
                tail,
                live
            }
            activity.received({journal})
            const log = createTemporaryObject(runJournal, screen, {pane: readingPane()})
            tryCompare(log, "count", 14)
            log.positionViewAtIndex(5, ListView.Beginning)
            waitForRendering(log)
            const line = log.itemAtIndex(5)
            log.contentY = line.y + 7
            const next = tail.slice(1).concat({
                ts: "00:00:25",
                event: "Следующий этап"
            })
            feed.activity.load(feed.address("journal"), true)
            activity.received({journal: Object.assign({}, journal, {tail: next})})
            waitForRendering(log)
            compare(log.itemAtIndex(4), line)
            compare(line.entry.event, tail[5].event)
            fuzzyCompare(log.contentY - line.y, 7, 1)

            log.positionViewAtBeginning()
            feed.activity.load(feed.address("journal"), true)
            activity.received({journal})
            waitForRendering(log)
            verify(log.atYBeginning)
            fuzzyCompare(log.headerItem.y - log.contentY, log.topMargin, 1)
        }

        // Статусы могут поменяться, пока человек выбирает этап на полной
        // схеме с клавиатуры. Сама кнопка вместе с фокусом остаётся на месте.
        function test_mapFocus() {
            failOnWarning(/.*/)
            const graph = {
                current: "one",
                nodes: ["one", "two"].map((id, i) => ({
                    id,
                    label: "Этап " + i,
                    point: [i, 0],
                    kind: "code",
                    status: i ? "pending" : "run"
                })),
                edges: [{
                    from: "one",
                    to: "two"
                }]
            }
            const map = createTemporaryObject(fullRoute, screen, {card: graph})
            const first = findChild(map, "map-one")
            first.forceActiveFocus()
            tryVerify(() => first.activeFocus)
            const changed = JSON.parse(JSON.stringify(graph))
            changed.nodes[0].status = "done"
            changed.nodes[1].status = "run"
            map.card = changed
            waitForRendering(map)
            compare(findChild(map, "map-one"), first)
            verify(first.done && first.activeFocus)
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
            const changed = nodes.slice()
            changed[10] = Object.assign({}, nodes[10], {status: "done"})
            feed.loadCard(feed.owner)
            card.received({card: {
                current: "n5",
                nodes: changed,
                edges: [],
                live: false
            }})
            waitForRendering(graph)
            compare(findChild(graph, "pipeline-step-n5"), current)
            compare(findChild(graph, "pipeline-step-n10"), selected)
            verify(selected.done)
            verify(first.activeFocus)
            compare(graph.contentX, 0)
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

        // Внизу показываем позицию работающего этапа независимо от
        // выбранного результата. У циклов своя нумерация проходов.
        function test_stagePosition() {
            const run = {
                current: "tests",
                nodes: [stage("plan"), stage("sandbox"), stage("tests"), stage("ship")]
            }

            compare(fmt.position(run), "Этап 2 из 3")
            run.current = "sandbox"
            compare(fmt.position(run), "")
            run.current = "missing"
            compare(fmt.position(run), "")
            run.current = "plan"
            run.progress = {
                round: 3,
                maxRounds: 5
            }
            compare(fmt.position(run), "Цикл 3 из 5")
        }

        // Остановка работает с другого этапа без команды закрытия.
        // В истории, офлайн и до нового графа подтверждать её нельзя.
        function test_stopWhileReading() {
            const row = Object.assign({}, feed.owner, {live: true})
            const live = gate("running")
            live.card.live = true
            live.card.command = "stop"
            live.card.current = "scout"
            feed.loadCard(row)
            card.received(live)
            feed.choose("gate_accept")
            verify(!feed.following && feed.canStop && !feed.canStopFirst)

            feed.show("journal")
            verify(feed.canStop)
            feed.openHistory("previous")
            verify(!feed.canStop)
            feed.show("result")
            verify(feed.canStop)

            feed.desk.connected = false
            verify(!feed.canStop)
            feed.desk.connected = true
            queue.received({rows: [row]})
            verify(!feed.canStop)
            card.received(live)
            verify(feed.canStop)

            for (const change of [{manual: "stopping"}, {readOnly: true}, {live: false}, {terminal: true}]) {
                feed.loadCard(Object.assign({}, row, change))
                card.received(live)
                verify(!feed.canStop)
            }
        }

        // Ответ о принятии команды приходит до нового списка и графа.
        // До подтверждения от сервера повторно останавливать нельзя.
        function test_stopInFlight() {
            const row = Object.assign({}, feed.owner, {live: true})
            const live = gate("running")
            live.card.live = true
            live.card.command = "stop"
            feed.loadCard(row)
            card.received(live)

            verify(feed.canStop && !feed.stopping)
            verify(writer.submit(feed.address("stop")))
            verify(feed.stopping && !feed.canStop)
            write.received({notice: "pipeStopping"})
            verify(feed.stopping && !feed.canStop && feed.rechecking)
            queue.received({rows: [Object.assign({}, row, {manual: "stopping"})]})
            card.received(live)
            verify(feed.stopping && !feed.canStop && !feed.rechecking)

            const stopped = Object.assign({}, row, {
                manual: "stopped",
                live: false
            })
            const paused = gate("paused")

            paused.card.command = "resume"
            feed.refresh()
            queue.received({rows: [stopped]})
            card.received(paused)
            verify(!feed.stopping && !feed.canStop && feed.writable)
        }

        // Группа остановленных объединяет несколько исходов. Надпись в ней
        // остаётся предупреждением до явного подтверждения в новой сводке.
        function test_stopUnconfirmed() {
            const row = Object.assign(queueRows()[0], {
                state: "unconfirmed",
                group: "stopped",
                manual: "unconfirmed"
            })
            const list = openQueue([row])
            const hint = () => findChild(list, "section-row-0")?.hint

            tryCompare(list, "count", 1)
            tryVerify(() => hint() === fmt.labels.pipeStopUnconfirmed)
            compare(fmt.summary({
                state: "unconfirmed",
                group: "running",
                stage: "TESTS",
                silent: true
            }).shortText, fmt.labels.pipeStopUnconfirmed)

            const stopped = Object.assign({}, row, {
                state: "stopped",
                manual: "stopped"
            })

            feed.refresh()
            queue.received({rows: [stopped]})
            card.received(gate())
            tryVerify(() => hint() === fmt.labels.pipeStopped)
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

        // На время перечитывания оставляем текст того же этапа. Старое
        // основание недоступно для решения даже при неизменном имени отчёта.
        function test_reportRefresh() {
            failOnWarning(/.*/)
            document.received({
                text: "Первый",
                basis: "old",
                snapshotId: "doc"
            })
            diff.received({
                changes: {files: [{path: "a"}]},
                snapshotId: "files"
            })
            const report = feed.doc
            const files = feed.diff
            feed.refresh()
            queue.received({rows: jobsList()})
            card.received(gate("second"))
            verify(!feed.doc)
            compare(feed.document.display, report)
            compare(feed.diff, files)
            verify(!feed.changes.reply)
            compare(document.last.previousSnapshot, "doc")
            compare(diff.last.previousSnapshot, "files")
            document.received({unchanged: true})
            diff.received({unchanged: true})
            compare(feed.doc, report)
            compare(feed.diff, files)

            feed.refresh()
            queue.received({rows: jobsList()})
            card.received(gate("third"))
            document.received({error: "access"})
            verify(!feed.doc && !feed.document.display)
            feed.choose("scout")
            compare(document.last.previousSnapshot, "")
            verify(!feed.document.display)
        }

        // Журнал и файлы относятся к попытке целиком. Новый этап не
        // переключает вкладку, а новая попытка не наследует их содержимое.
        function test_readingAcrossStages() {
            failOnWarning(/.*/)
            feed.show("journal")
            activity.received({journal: {tail: [{event: "Первое"}]}})
            const before = feed.journal
            const other = gate("new")
            other.card.current = "scout"
            feed.refresh()
            queue.received({rows: jobsList()})
            card.received(other)
            compare(feed.tab, "journal")
            compare(feed.journal, before)
            verify(feed.activity.busy && !feed.activity.reply)
            activity.received({journal: {tail: [{event: "Второе"}]}})
            compare(feed.journal.tail[0].event, "Второе")

            feed.show("changes")
            diff.received({changes: {files: [{path: "a"}]}})
            feed.refresh()
            queue.received({rows: jobsList()})
            card.received(gate("next"))
            compare(feed.tab, "changes")
            compare(feed.diff.files[0].path, "a")
            verify(feed.changes.busy && !feed.changes.reply)
            feed.select(view.visible[2])
            verify(!feed.diff && !feed.journal && !feed.document.display)
            compare(feed.tab, "result")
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

        // Подтверждение next открывает только следующие поля этого редактора.
        // Пока список и граф обновляются, остальные действия по-прежнему закрыты.
        function test_runnerNextWhileRefreshing() {
            const state = runnerCard()
            const editor = feed.editor
            const count = write.count
            runners.received({
                settings: settings(),
                runners: ["worker"]
            })
            editor.update("speed", "standard")
            verify(!editor.editable)
            const saved = settings(4)
            saved.selection = write.last.change.selection
            write.received({
                settings: saved,
                notice: "pipeRunnerSaved"
            })
            verify(feed.rechecking)
            verify(feed.queue.busy)
            verify(!feed.writable)
            verify(editor.editable)
            editor.update("effort", "")
            compare(write.count, count + 2)
            compare(write.last.change.expectedRevision, 4)
            compare(write.last.change.requestId, "save-4")
            compare(write.last.change.selection.speed, "standard")
            verify(!editor.editable)

            write.received({error: "pipeRunnerChanged"})
            verify(!editor.canPick)
            verify(!feed.writable)
            queue.received({rows: jobsList()})
            card.received(state)
            verify(feed.writable)
            verify(!editor.editable)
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
