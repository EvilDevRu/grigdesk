pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/modules/inbox"
import "../../client/ui/services"
import "../../client/ui/state" as State

TestCase {
    id: test
    name: "Inbox"
    readonly property var labels: new Proxy({}, {get: (obj, key) => String(key)})

    component Reader: QtObject {
        property var sent: []
        property int resets: 0
        signal received(var reply)

        function fetch(request) {
            sent = sent.concat([request])
        }

        function reset() {
            resets++
        }
    }

    Component {
        id: fixture
        QtObject {
            id: app
            signal leaving()
            property bool single: false
            property bool online: true
            readonly property bool localMode: online
            property var initial: ({})
            readonly property var memory: Object.assign({}, initial)
            property var dialog: null
            readonly property var catalog: ({
                project: id => id === "shop" ? {title: "Магазин"} : null
            })
            property var nav: ({
                labels: test.labels,
                desk: app
            })
            property Reader reader: Reader {}
            property Reader source: Reader {}
            property Reader watch: Reader {}
            property Reader projects: Reader {}
            property Reader writes: Reader {}
            property var readers: ({
                inboxDetail: source,
                inboxWatch: watch
            })
            property State.Operations jobs: State.Operations {}
            property State.ChannelWriter channelWriter: State.ChannelWriter {
                registry: app.jobs
                reader: app.writes
                available: app.online
            }
            property InboxState model: InboxState {
                host: app
                memory: app.memory
                single: app.single
                onConfirm: (title, hint, callback) => app.dialog = callback
                onChooseBoard: (hint, boards, files, callback) => app.dialog = {
                    hint,
                    boards,
                    files,
                    callback
                }
                onCancelConfirmation: app.dialog = null
            }
        }
    }

    Component {
        id: destination
        Window {
            id: window
            readonly property var app: fixture.createObject(window)
            property alias popup: picker
            width: 360
            height: 610
            visible: true

            InboxTaskDialog {
                id: picker
                labels: test.labels
                reader: window.app.projects
            }
        }
    }

    Component {
        id: directory
        Window {
            id: window
            readonly property var app: fixture.createObject(window, {single: true})
            width: 320
            height: 560
            visible: true

            InboxDirectory {
                anchors.fill: parent
                controller: window.app.model
            }
        }
    }

    Component {
        id: conversation
        Window {
            id: window
            readonly property var app: fixture.createObject(window)
            property alias list: thread
            width: 520
            height: 240
            visible: true

            InboxMessages {
                id: thread
                controller: window.app.model
                anchors.fill: parent
            }
        }
    }

    // Снимки заданы вручную. Очерёдность ответов списка, темы и решения
    // не должна зависеть от того, какой из сетевых запросов оказался быстрее.
    function start(options = {}) {
        failOnWarning(/.*/)
        const app = createTemporaryObject(fixture, test, options)
        verify(app)
        tryVerify(() => app.reader.sent.length > 0)
        return app
    }

    function row(ref, remaining = 2) {
        return {
            ref,
            source: "Каталог",
            channel: "telegram",
            label: "Telegram",
            project: "shop",
            title: "Товар",
            files: false,
            lastAt: 0,
            total: 2,
            remaining
        }
    }

    // Вторая строка остаётся независимой при любом решении первой.
    // Последовательность двух решений покрывает всю карточку со статусом mixed.
    function page(ref, first = null, second = null) {
        return {
            rows: [row(ref, Number(!first) + Number(!second))],
            item: {
                ref,
                revision: "v1",
                messages: [
                    {
                        messageRef: "a",
                        decision: first
                    },
                    {
                        messageRef: "b",
                        decision: second
                    }
                ]
            }
        }
    }

    // Проверяем настоящий делегат выпадающего списка. При открытии
    // окна Qt создаёт делегаты только после назначения модели.
    function pickChoice(choice, index) {
        mouseClick(choice)
        tryCompare(choice.popup, "opened", true)
        tryVerify(() => !!choice.popup.contentItem.itemAtIndex(index))
        mouseClick(choice.popup.contentItem.itemAtIndex(index))
        tryCompare(choice.popup, "visible", false)
        compare(choice.currentIndex, index)
    }

    // У обращений могут совпасть названия источников и части заголовков.
    // Выбор в списке должен совпасть с подписью Telegram целиком.
    function test_filterChat() {
        failOnWarning(/.*/)

        const window = createTemporaryObject(directory, test)
        const app = window.app
        const model = app.model
        const other = Object.assign(row("other"), {source: "Каталог товаров"})
        const issue = Object.assign(row("issue"), {channel: "github"})
        const extra = Object.assign(row("extra"), {title: "Цена"})

        tryVerify(() => app.reader.sent.length > 0)
        app.reader.received({rows: [row("one"), extra, other, issue, row("done", 0)]})

        const choice = findChild(window.contentItem, "inbox-chat-filter")

        verify(choice && choice.visible)
        compare(choice.count, 4)
        compare(choice.currentIndex, 0)

        const index = choice.items.findIndex(item => item.label === "Каталог")

        verify(index > 0)
        pickChoice(choice, index)
        compare(model.matches.map(item => item.ref).join(), "one,extra")
        compare(model.queue.length, 4)
        verify(!model.target)

        model.search = "товар"
        compare(model.matches.length, 1)
        model.tab(true)
        compare(model.matches[0].ref, "done")
        compare(choice.count, 4)

        model.tab(false)
        pickChoice(choice, 0)
        compare(model.search, "товар")
        compare(model.matches.length, 3)
        compare(app.reader.sent.length, 1)
    }

    // Сохраняем подготовленную карточку при совпадении, при смене чата
    // открываем подходящую строку. Пустая выборка не разрешает общий preview.
    function test_filterCardAndMemory() {
        const app = start()
        const model = app.model
        const reply = page("one")
        const other = Object.assign(row("other"), {source: "Оплата"})

        reply.rows.push(other)
        app.reader.received(reply)
        model.toggle("a")
        model.filterChat(model.chatKey(reply.rows[0]))
        compare(model.selection.join(), "b")
        compare(app.reader.sent.length, 1)

        model.filterChat(model.chatKey(other))
        compare(app.reader.sent[1].ref, "other")
        verify(!model.card)
        reply.item.ref = "other"
        app.reader.received(reply)
        compare(model.card.ref, "other")
        model.tab(true)
        verify(!model.target)
        compare(model.matches.length, 0)
        app.leaving()

        const next = start({initial: app.memory})

        verify(!next.reader.sent[0].preview)
        next.reader.received({rows: [row("elsewhere", 0)]})
        compare(next.model.matches.length, 0)
        verify(next.model.chatOptions.some(item => item.label === "Оплата"))
        next.model.filterChat("")
        compare(next.reader.sent[1].ref, "elsewhere")
    }

    // Строка GitHub ссылается на конкретную карточку даже на узком экране.
    // Если решение уже принято, вкладку выбираем по свежей карточке.
    function test_issueLinks() {
        const initial = {
            target: {
                channel: "github",
                ref: "issue"
            },
            selected: {ref: "old"},
            search: "старый поиск",
            chatFilter: "telegram:Оплата"
        }
        const app = start({
            initial,
            single: true
        })
        const done = {status: "skipped"}
        const reply = page("issue", done, done)

        compare(app.reader.sent[0].ref, "issue")
        verify(!app.reader.sent[0].preview)
        compare(app.source.sent.length, 0)
        reply.rows[0].channel = "github"
        reply.rows.unshift(row("telegram", 0))
        app.reader.received(reply)
        compare(app.model.card.ref, "issue")
        compare(app.model.search, "")
        compare(app.model.chatFilter, "github")
        verify(app.model.history)
        compare(app.model.matches.length, 1)
        compare(app.model.matches[0].ref, "issue")

        app.leaving()
        app.memory.target = {channel: "github"}
        const next = start({initial: app.memory})

        compare(next.reader.sent[0].ref, "")
        verify(!next.reader.sent[0].preview)
        verify(!next.model.history)
        next.reader.received({rows: [row("telegram")]})
        compare(next.model.matches.length, 0)
        verify(!next.model.target)
    }

    // Одинаковое название в общем списке не подменяет адрес темы.
    // После ошибки источника запрещён автоматический переход к соседу.
    function test_outsideFirstPage() {
        const target = {
            ref: "exact",
            chatId: -42,
            threadId: 7
        }
        const initial = {
            target,
            search: "старый поиск",
            chatFilter: "telegram:Оплата",
            history: true
        }
        const app = start({initial})
        const model = app.model
        compare(model.search, "")
        compare(model.chatFilter, "")
        compare(app.memory.target, null)
        compare(app.source.sent[0].chatId, -42)
        compare(app.source.sent[0].threadId, 7)
        compare(app.reader.sent[0].ref, "")
        verify(!app.reader.sent[0].preview)

        app.reader.received({
            rows: [row("other")],
            judging: "exact",
            truncated: true
        })
        verify(model.truncated)
        verify(!model.card)
        app.source.received(page("exact"))
        compare(model.card.ref, "exact")
        verify(model.analyzing)
        compare(model.queue.length, 2)
        compare(model.matches[0].ref, "exact")

        model.reload()
        app.source.received(page("exact"))
        app.reader.received({
            rows: [row("exact"), row("other")],
            judging: "other",
            partial: true
        })
        compare(model.queue.length, 2)
        verify(!model.analyzing)
        verify(model.partial)
        model.reload()
        app.reader.received({rows: [row("other")]})
        app.source.received({error: "inboxChanged"})
        compare(model.target.ref, "exact")
        compare(model.failure, "inboxChanged")
        verify(!model.card && model.blocked)
        compare(model.queue.length, 1)
    }

    // Обновление переданного сервером списка не расширяет выбор оператора.
    // Позднее событие после ухода не открывает новое чтение или подписку.
    function test_realtimeSelection() {
        const app = start()
        const model = app.model
        verify(app.reader.sent[0].preview)
        app.reader.received(page("one"))
        compare(model.selection.join(), "a,b")
        model.toggle("b")
        model.note = "Пояснение"
        app.watch.received({changed: true})
        tryVerify(() => app.reader.sent.length === 2, 2400)
        compare(app.reader.sent[1].ref, "one")
        const fresh = page("one")
        fresh.item.messages.push({messageRef: "c"})
        fresh.rows[0].remaining++
        fresh.rows[0].total++
        app.reader.received(fresh)
        compare(model.selection.join(), "a")
        compare(model.note, "Пояснение")
        model.open(row("other"))
        compare(model.note, "")
        compare(model.selection.length, 0)
        app.reader.received(page("other"))
        compare(model.selection.join(), "a,b")

        model.search = "магазин"
        compare(model.matches.length, 1)
        model.search = "SHOP"
        compare(model.matches.length, 1)
        model.search = "ТоваР"
        compare(model.matches.length, 1)
        app.leaving()
        compare(app.memory.search, "ТоваР")
        verify(app.watch.resets > 0)
        const watches = app.watch.sent.length
        app.watch.received({changed: true})
        compare(app.watch.sent.length, watches)
        verify(!model.refreshDue)
    }

    // После ошибки чтения повторный запрос сохраняет даже пустой выбор.
    // Новые сообщения не становятся частью подготовленной задачи сами собой.
    function test_interruptedRefresh() {
        const app = start()
        const model = app.model
        app.reader.received(page("one"))
        model.toggle("a")
        model.toggle("b")
        model.note = "Скриншот"
        model.reload()
        app.reader.received({error: "offline"})
        verify(!model.card && model.blocked)
        model.reload()
        app.reader.received(page("one"))
        compare(model.selection.length, 0)
        compare(model.note, "Скриншот")
        model.ask("task")
        verify(!app.dialog)
        model.toggle("b")
        model.ask("task")
        verify(!!app.dialog)
        model.reload()
        const changed = page("one")
        changed.item.revision = "v2"
        app.reader.received(changed)
        app.dialog()
        compare(app.writes.sent.length, 0)
    }

    // Отсутствие подключения не разрешает POST. При одной доске остаётся
    // обычное подтверждение и адрес поколения, даже если его значение нулевое.
    function test_oneBoard() {
        const app = start()
        const data = page("one")
        data.taskBoards = []
        app.reader.received(data)
        app.model.ask("task")
        compare(app.model.failure, "inboxNoTracker")
        verify(!app.dialog)
        app.model.reload()
        data.taskBoards = [{
            id: "one-board",
            name: "Первая",
            generation: 0
        }]
        app.reader.received(data)
        app.model.ask("task")
        app.dialog()
        compare(app.writes.sent.length, 1)
        compare(app.writes.sent[0].board, "one-board")
        compare(app.writes.sent[0].generation, 0)
    }

    // Проверяем реальные кнопки модального окна и выпадающий список проекта.
    // Отмена и смена доски не отправляют задачу, сообщение и пояснение сохраняются.
    function test_chooseBoard() {
        failOnWarning(/.*/)
        const window = createTemporaryObject(destination, test)
        const app = window.app
        const popup = window.popup
        const data = page("one")

        data.taskBoards = [
            {
                id: "main",
                name: "Основная",
                primary: true,
                generation: 1
            },
            {
                id: "other",
                name: "Другая",
                projects: true,
                generation: 4
            }
        ]
        tryVerify(() => app.reader.sent.length > 0)
        app.reader.received(data)
        app.model.toggle("a")
        app.model.note = "  Вторая строка  "

        const open = () => {
            app.model.ask("task")
            const args = app.dialog

            popup.ask(args.hint, args.boards, args.files, args.callback)
            tryCompare(popup, "opened", true)
        }
        open()
        const button = name => findChild(popup.contentItem, "inbox-board-" + name)

        verify(!button("create").enabled)
        mouseClick(button("main"))
        verify(button("create").enabled)
        mouseClick(button("cancel"))
        tryCompare(popup, "visible", false)
        compare(app.writes.sent.length, 0)

        open()
        verify(!button("create").enabled)
        mouseClick(button("other"))
        verify(!button("create").enabled)
        compare(app.projects.sent[0].driver, "other")
        compare(app.projects.sent[0].generation, 4)
        verify(app.projects.sent[0].groupsOnly)
        app.projects.received({
            groups: [{
                id: "9",
                name: "Группа"
            }]
        })

        const choice = button("project")

        tryVerify(() => choice.visible && choice.width > 0)
        pickChoice(choice, 1)
        mouseClick(button("create"))
        tryCompare(popup, "visible", false)
        compare(app.writes.sent.length, 1)

        const request = app.writes.sent[0]
        compare(request.board, "other")
        compare(request.generation, 4)
        compare(request.groupId, 9)
        compare(request.messageRefs.join(), "b")
        compare(request.note, "Вторая строка")
        app.writes.received({taskId: "8", filesOmitted: true})
        verify(app.model.filesOmitted)
        compare(app.model.receipt, "inboxTaskCreated")
    }

    // Длинная переписка не должна уходить в начало при пересъёмке очереди.
    // При смене карточки позиция из предыдущей переписки не переносится.
    function test_threadPosition() {
        failOnWarning(/.*/)
        const window = createTemporaryObject(conversation, test)
        verify(window)
        const app = window.app
        const thread = window.list
        tryVerify(() => app.reader.sent.length > 0 && thread.height > 0)
        const reply = page("one")
        reply.item.messages = Array.from({length: 24}, (_, index) => ({
            messageRef: "m" + index,
            text: "Сообщение " + index,
            occurredAt: 1
        }))
        app.reader.received(reply)
        tryCompare(thread, "count", 24)
        tryVerify(() => thread.contentHeight > thread.height * 3)
        thread.forceLayout()
        thread.positionViewAtIndex(6, ListView.Beginning)
        const offset = thread.contentY - thread.originY
        verify(offset > 0)

        app.model.reload()
        app.reader.received(JSON.parse(JSON.stringify(reply)))
        tryVerify(() => Math.abs(thread.contentY - thread.originY - offset) < 1)
        app.model.open(row("other"))
        reply.item.ref = "other"
        app.reader.received(reply)
        tryCompare(thread, "count", 24)
        tryVerify(() => thread.atYBeginning)
    }

    // Сохранённое решение по первой части и пропуск второй завершают
    // обращение. Восстановление относится к одной версии пропуска.
    function test_mixedHistory() {
        const app = start()
        const model = app.model
        const task = {
            status: "task",
            taskId: "8"
        }
        const skip = {
            status: "skipped",
            decisionId: "skip",
            version: 3
        }
        app.reader.received(page("one", task))
        compare(model.selection.join(), "b")
        model.ask("dismiss")
        verify(!app.channelWriter.running)
        app.dialog()
        app.dialog = null
        compare(app.writes.sent[0].messageRefs.join(), "b")
        app.writes.received({})
        app.reader.received(page("one", task, skip))
        verify(model.history)
        compare(model.queue.length, 0)
        compare(model.past.length, 1)
        model.ask("reset", model.card.messages[0])
        verify(!app.dialog)
        model.ask("reset", model.card.messages[1])
        app.dialog()
        const request = app.writes.sent[1]
        compare(request.decisionId, "skip")
        compare(request.decisionVersion, 3)
        compare(request.messageRefs.join(), "b")
        app.writes.received({})
        app.reader.received(page("one", task))
        verify(!model.history)
        compare(model.queue.length, 1)
        compare(model.selection.join(), "b")
    }

    // При сужении окна во время первого запроса ещё не выбрана карточка.
    // Тап, возврат к списку и повторное расширение сохраняют актуальную вкладку.
    function test_resize() {
        const app = start()
        const model = app.model
        app.single = true
        app.reader.received(page("one"))
        verify(!model.target)
        model.open(row("one"))
        app.reader.received(page("one"))
        verify(model.target)
        verify(model.back())
        verify(!model.target)
        app.single = false
        compare(app.reader.sent[2].ref, "one")
        app.reader.received(page("one"))
        compare(model.card.ref, "one")
        verify(!model.back())
    }

    // Внешний переход разрешён только на адрес своего канала.
    // Неизвестный канал и похожее имя узла не открывают ссылку.
    function test_sourceLinks() {
        const telegram = "https://t.me/c/10001/123/456"
        const github = "https://github.com/shop/web/issues/7"
        const card = (id, url) => ({
            channel: {id},
            source: {url}
        })
        compare(Format.incomingLink(card("telegram", telegram)), telegram)
        compare(Format.incomingLink(card("github", github)), github)
        compare(Format.incomingLink(card("telegram", github)), "")
        compare(Format.incomingLink(card("github", github.replace(".com", ".com.example"))), "")
        compare(Format.incomingLink(card("unknown", telegram)), "")
    }
}
