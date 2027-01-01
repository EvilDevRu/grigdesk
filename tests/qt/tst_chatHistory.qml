import QtQuick
import QtTest
import "../../client/ui/modules/chats" as Chats

TestCase {
    id: test
    name: "ChatHistory"
    width: 360
    height: 240
    when: windowShown

    Item {
        id: surface
        parent: test.parent
        anchors.fill: parent
    }

    Component {
        id: author
        Chats.MessageAgent {
            width: message.width
        }
    }

    Component {
        id: wideTable
        Chats.MessageTable {
            width: 210
            height: implicitHeight
            messageSource: "Широкая ячейка"
            desk: ({
                appearance: {size: 16},
                textMenu: {show: () => test.fail("Прокрутка таблицы открыла контекстное меню")},
                labels: {
                    chatTableLess: "Свернуть",
                    chatTableMore: "Показать ещё",
                    chatCopyCell: "Скопировать ячейку"
                }
            })
            part: ({
                widths: Array(8).fill(160),
                rows: [Array(8).fill({html: "Широкая ячейка", alignment: TextEdit.AlignLeft})]
            })
        }
    }

    QtObject {
        id: source
        signal received(var page)
        function reset() {}
        function fetch(request) {}
    }
    Chats.Pages {
        id: pages
        reader: source
    }

    // Канал с записью запросов: проверяем число чтений и курсор каждого.
    component Channel: QtObject {
        property var requests: []
        signal received(var page)
        function fetch(request) {
            requests.push(request.cursor || "")
        }
        function reset() {}
    }
    Channel {
        id: channel
    }
    Chats.Pages {
        id: paged
        reader: channel
    }

    component Preview: Item {
        required property string imageSource
    }
    Repeater {
        id: previews
        model: ListModel {
            id: steps
        }
        delegate: Preview {}
    }

    /**
     * Строка имеет тот же публичный набор полей, что и окно истории Go.
     * Каждая проверка создаёт отдельные вложенные массивы действий и файлов.
     */
    function row(role, text, run = "", block = "", extra = {}) {
        return Object.assign({
            role,
            text,
            runId: run,
            blockId: block,
            intermediate: !!block,
            inTurn: false,
            messageId: "",
            provider: "",
            modelName: "",
            actualModel: "",
            actions: [],
            results: [],
            changed: "",
            files: [],
            sentAt: 0,
            startedAt: 0,
            stopped: false
        }, extra)
    }

    function page(rows, cursor = "") {
        source.received({
            rows,
            cursor
        })
    }

    function init() {
        pages.reset({kind: "history"})
    }

    // У плиток в широкой и узкой ленте разная чётность стороны.
    // Проверяем реальные отступы значка после округления координат в Qt.
    function test_providerCentered() {
        failOnWarning(/.*/)

        for (const narrow of [false, true]) {
            const message = row("assistant", "", "", "", {
                index: 0,
                width: narrow ? 320 : 720,
                narrow,
                failed: false,
                stamp: false,
                latest: true,
                provider: "Codex",
                desk: {
                    catalog: {chatModel: () => null},
                    labels: {
                        copy: "Копировать",
                        chatReply: "Ответить"
                    }
                }
            })
            const header = createTemporaryObject(author, surface, {message})
            const icon = findChild(header, "messageProvider-0")

            tryCompare(icon.parent, "width", header.tile)
            compare(icon.x, icon.parent.width - icon.x - icon.width)
            compare(icon.y, icon.parent.height - icon.y - icon.height)
        }
    }

    /**
     * Жест начинается на тексте первой ячейки широкой таблицы.
     * Перетаскивание двигает таблицу по горизонтали.
     */
    function test_dragTableCell() {
        failOnWarning(/.*/)
        const table = createTemporaryObject(wideTable, surface)
        const viewport = findChild(table, "messageTableViewport")
        const cell = findChild(table, "messageTableCell")

        verify(viewport.contentWidth > viewport.width)
        verify(!cell.selectByMouse)
        compare(viewport.contentX, 0)
        mouseDrag(cell, cell.width * 0.8, cell.height / 2, -75, 0)
        tryVerify(() => viewport.contentX > 0)
    }

    /**
     * Последнее окно началось с итога. При догрузке возвращаем пояснение между
     * двумя вызовами и сохраняем как открытое состояние, так и имя вложения.
     */
    function test_continuation() {
        const answer = row("assistant", "готово", "A")
        answer.actions = [
            {
                title: "первое",
                status: "done",
                at: 1
            },
            {
                anchor: "p",
                at: 2
            },
            {
                title: "второе",
                status: "failed",
                at: 3
            }
        ]
        page([answer], "older")
        compare(pages.get(0).progress.count, 2)
        const progress = pages.get(0).progress
        pages.setProperty(0, "opened", true)
        const user = row("user", "вопрос")
        user.files = ["сумма, за год.csv", "отчёт.md"]
        pages.fetch(true)
        page([user, row("assistant", "пояснение", "A", "p")])

        compare(pages.count, 2)
        compare(pages.get(0).files.count, 2)
        compare(pages.get(0).files.get(0).fileName, "сумма, за год.csv")
        const answerRow = pages.get(1)
        verify(answerRow.opened)
        verify(answerRow.progress === progress)
        verify(answerRow.failedAction)
        compare(answerRow.actionCount, 2)
        compare(answerRow.progress.count, 3)
        compare(answerRow.progress.get(1).title, "пояснение")
        compare(answerRow.progress.get(1).at, 2)
        compare(answerRow.progress.get(2).status, "failed")
        compare(pages.matches("год.csv")[0].index, 0)
        compare(pages.matches("пояснение")[0].step, 1)
        compare(pages.matches("второе")[0].step, 2)
        compare(pages.matches("готово")[0].step, -1)
    }

    /**
     * Поиск учитывает и подпись, и исходное имя, независимо от локали.
     * Текст пояснения и одноимённый вызов стороннего сервера не переименовываем.
     */
    function test_toolLabels() {
        const answer = row("assistant", "готово", "A")
        const known = "mcp__grigdesk-work__grigdesk_help"
        const other = "mcp__other__grigdesk_help"
        const labels = {chatHelp: "Изучает документацию"}
        answer.actions = [
            {
                title: known,
                status: "done",
                at: 1
            },
            {
                title: other,
                status: "",
                at: 2
            }
        ]
        page([row("assistant", "grigdesk_help", "A", "1"), answer])
        compare(pages.matches("документацию", labels).length, 1)
        compare(pages.matches("документацию", labels)[0].step, 1)
        compare(pages.matches("grigdesk_help", labels).length, 3)
        compare(pages.projection.tool(other, labels).label, other)
        compare(pages.projection.tool(known, {chatHelp: "Help"}).label, "Help")
    }

    /**
     * Строка действия называет глагол и добавляет публичную деталь вызова:
     * имя файла и команда продолжают фразу, запрос отделён точкой. Неизвестный
     * инструмент показывается собственным именем, без детали остаётся подпись.
     */
    function test_actionLabels() {
        const labels = {
            chatReadFile: "Читает файл",
            chatEditFile: "Изменяет файл",
            chatCreateFile: "Создаёт файл",
            chatDeleteFile: "Удаляет файл",
            chatWriteFile: "Записывает файл",
            chatCommand: "Выполняет команду",
            chatWebSearch: "Ищет информацию",
            chatSearchFiles: "Ищет текст в проекте",
            chatHelp: "Проверяет документацию",
            chatTool: "Инструмент"
        }
        const projection = pages.projection
        compare(projection.action("Read", "Conversation.qml", labels), "Читает файл Conversation.qml")
        compare(projection.action("mcp__grigdesk-work__Read", "", labels), "Читает файл")
        compare(projection.action("Bash", "npm test", labels), "Выполняет команду npm test")
        compare(projection.action("WebSearch", "тайминги Codex", labels),
            "Ищет информацию   ·   тайминги Codex")
        compare(projection.action("Grep", "", labels), "Ищет текст в проекте")
        compare(projection.action("grigdesk_help", "", labels), "Проверяет документацию")
        compare(projection.action("Edit", "MessageRow.qml", labels, "update"), "Изменяет файл MessageRow.qml")
        compare(projection.action("Edit", "New.qml", labels, "add"), "Создаёт файл New.qml")
        compare(projection.action("Edit", "Old.qml", labels, "delete"), "Удаляет файл Old.qml")
        compare(projection.action("Write", "New.qml", labels), "Создаёт файл New.qml")
        compare(projection.action("custom_tool", "x", labels), "custom_tool   ·   x")
        compare(projection.tool("grigdesk_browser", {chatBrowser: "Браузер"}).icon, "browser")
        compare(projection.tool("AskUserQuestion", {chatAskUser: "Ждёт"}).label, "Ждёт")
    }

    /**
     * Живой снимок хода раскладывается той же сводкой, что окно истории:
     * вызовы с деталью, пояснения по якорям, ошибки и счётчик вытеснения.
     * Сохранённый ответ получает ту же деталь в строке действия.
     */
    function test_liveTurn() {
        const turn = {
            steps: 6,
            startedAt: 100,
            current: {name: "Edit", detail: "Composer.qml", path: "/repo/Composer.qml"},
            rows: [
                {role: "assistant", text: "Изучу структуру проекта.", runId: "run", blockId: "t1",
                    intermediate: true, sentAt: 10, actions: [], files: []},
                {role: "assistant", text: "Проверю реализацию.", runId: "run", blockId: "t2",
                    intermediate: true, sentAt: 30, actions: [], files: []}
            ],
            actions: [
                {dropped: 4},
                {anchor: "t1", at: 10},
                {title: "Read", detail: "Conversation.qml", status: "done", at: 11},
                {title: "Bash", detail: "npm test", status: "failed", at: 20},
                {anchor: "t2", at: 30}
            ]
        }
        const model = Qt.createQmlObject("import QtQuick; ListModel {}", test)
        const summary = pages.projection.live(model, turn)
        compare(summary.actionCount, 2)
        verify(summary.failedAction)
        compare(summary.dropped, 4)
        compare(model.count, 4)
        compare(model.get(0).explanation, true)
        compare(model.get(0).title, "Изучу структуру проекта.")
        compare(model.get(1).title, "Read")
        compare(model.get(1).detail, "Conversation.qml")
        compare(model.get(1).status, "done")
        compare(model.get(2).title, "Bash")
        compare(model.get(2).status, "failed")
        compare(model.get(3).title, "Проверю реализацию.")
        compare(model.get(3).at, 30)
        compare(pages.projection.live(model, null).actionCount, 0)
        compare(model.count, 0)
        model.destroy()

        const answer = row("assistant", "готово", "run")
        answer.actions = turn.actions.slice(1)
        page([Object.assign({}, turn.rows[0]), answer])
        compare(pages.get(0).progress.get(0).explanation, true)
        compare(pages.get(0).progress.get(1).detail, "Conversation.qml")
        compare(pages.matches("conversation.qml").length, 1)
    }

    /**
     * Каждый вызов — отдельная строка. Одинаковые имя, файл или команда не
     * сливаются в серию; ошибка и неизвестный результат остаются на своих местах.
     */
    function test_separateActions() {
        const answer = row("assistant", "готово", "A")
        answer.actions = [
            {title: "Edit", key: "e1", detail: "a.ts", status: "done", at: 11},
            {title: "Edit", key: "e2", detail: "b.ts", status: "done", at: 12},
            {title: "Edit", key: "e3", detail: "c.ts", status: "failed", at: 13},
            {title: "Bash", key: "b1", detail: "go test", status: "done", at: 14},
            {title: "Bash", key: "b2", detail: "go test", status: "running", at: 15},
            {title: "Read", key: "r1", detail: "d.ts", status: "", at: 16}
        ]
        page([answer])
        const result = pages.get(0)
        verify(result.failedAction)
        compare(result.actionCount, 6)
        compare(result.progress.count, 6)
        compare(pages.matches("b.ts").length, 1)
        compare(result.progress.get(0).status, "done")
        compare(result.progress.get(2).status, "failed")
        compare(result.progress.get(3).detail, "go test")
        compare(result.progress.get(4).detail, "go test")
        compare(result.progress.get(4).status, "running")
        compare(result.progress.get(5).status, "")
        for (let i = 0; i < 6; ++i) {
            verify(result.progress.get(i).seriesSize === undefined)
            compare(result.progress.get(i).key.length > 0, true)
        }
    }

    /**
     * Дополнение хода сохраняет старые делегаты. Уточнение вызова меняет
     * роли на месте, а сокращение окна удаляет только вытесненные строки.
     */
    function test_liveUpdate() {
        const model = Qt.createQmlObject("import QtQuick; ListModel {}", test)
        const first = {title: "Read", key: "a", status: "running", files: ["a.qml"]}
        const next = {title: "Edit", key: "b"}
        pages.projection.live(model, {actions: [first]})
        let removed = 0
        let resets = 0
        model.rowsRemoved.connect(() => ++removed)
        model.modelReset.connect(() => ++resets)
        const done = {
            title: "Read",
            key: "a",
            status: "done",
            image: "/art/logo.png"
        }
        pages.projection.live(model, {actions: [done, next]})
        compare(resets, 0)
        compare(removed, 0)
        compare(model.count, 2)
        compare(model.get(0).status, "done")
        compare(model.get(0).hasFiles, false)
        compare(model.get(0).filesJson, "")
        compare(model.get(0).imageSource, done.image)
        pages.projection.live(model, {actions: [next]})
        compare(model.count, 1)
        compare(model.get(0).key, "b")
        compare(model.get(0).imageSource, "")
        model.destroy()
    }

    /**
     * При вытеснении начала хода, вставке пояснения и новой команде делегат
     * картинки остаётся у прежнего вызова, даже когда его индекс меняется.
     */
    function test_liveImageShift() {
        const read = {
            title: "Read",
            key: "pic",
            image: "art/logo.png"
        }
        const command = {
            title: "Bash",
            key: "cmd"
        }

        const next = {
            title: "Bash",
            key: "next"
        }

        pages.projection.live(steps, {actions: [command, read]})

        const preview = previews.itemAt(1) as Preview

        verify(!!preview)

        pages.projection.live(steps, {
            actions: [{dropped: 1}, read, next]
        })
        compare(steps.count, 2)
        verify(previews.itemAt(0) === preview)

        pages.projection.live(steps, {
            rows: [row("assistant", "Пояснение", "A", "note")],
            actions: [{anchor: "note"}, read, next]
        })
        compare(steps.count, 3)
        verify(previews.itemAt(1) === preview)
        compare(preview.imageSource, read.image)
        steps.clear()
    }

    /**
     * Живой снимок и сохранённая история дают одинаковую строку правки:
     * вид, ключ, строки патча, счётчики и отметка сокращения.
     */
    function test_liveSavedDiff() {
        const changes = [
            {path: "/repo/ChatPage.qml", kind: "update", added: 2, removed: 1,
                rows: [{kind: "ctx", text: "same"}, {kind: "del", text: "old"},
                    {kind: "add", text: "new"}, {kind: "add", text: "more"}]},
            {path: "/repo/New.qml", kind: "add", added: 1, removed: 0,
                rows: [{kind: "add", text: "created"}]}
        ]
        const action = {
            title: "Edit", key: "e1", detail: "2 файла", status: "done", at: 11,
            changeKind: "update", added: 3, removed: 1, truncated: true, omittedChanges: 2,
            changes, files: ["/repo/ChatPage.qml", "/repo/New.qml"]
        }
        const model = Qt.createQmlObject("import QtQuick; ListModel {}", test)
        const live = pages.projection.live(model, {
            rows: [],
            actions: [action]
        })
        const saved = row("assistant", "готово", "A")
        saved.actions = [action]
        page([saved])
        compare(live.actionCount, 1)
        const history = pages.get(0).progress.get(0)
        compare(history.title, model.get(0).title)
        compare(history.detail, model.get(0).detail)
        compare(history.key, "e1")
        compare(history.status, "done")
        compare(history.changeKind, "update")
        compare(history.changesJson, model.get(0).changesJson)
        compare(JSON.parse(history.changesJson).length, 2)
        compare(JSON.parse(history.changesJson)[0].rows.length, 4)
        compare(history.filesJson, model.get(0).filesJson)
        compare(history.added, 3)
        compare(history.removed, 1)
        compare(history.truncated, true)
        compare(history.omittedChanges, 2)
        compare(history.hasChanges, true)
        compare(history.hasFiles, true)
        model.destroy()
    }

    /**
     * Файлы без патча сохраняют пути; две правки одного файла остаются
     * самостоятельными, а создание и удаление несут собственный вид.
     */
    function test_fileActions() {
        const answer = row("assistant", "готово", "A")
        answer.actions = [
            {title: "Edit", key: "e1", detail: "same.qml", status: "done", at: 1,
                changeKind: "update", changes: [{path: "/repo/same.qml", kind: "update",
                    added: 1, removed: 1, rows: [{kind: "del", text: "a"}, {kind: "add", text: "b"}]}]},
            {title: "Edit", key: "e2", detail: "same.qml", status: "done", at: 2,
                changeKind: "update", changes: [{path: "/repo/same.qml", kind: "update",
                    added: 1, removed: 0, rows: [{kind: "add", text: "c"}]}]},
            {title: "Edit", key: "e3", detail: "New.qml", status: "done", at: 3,
                changeKind: "add", files: ["/repo/New.qml"]},
            {title: "Read", key: "r1", detail: "Old.qml", status: "done", at: 4,
                files: ["/repo/Old.qml"]},
            {title: "Edit", key: "e4", detail: "Old.qml", status: "done", at: 5,
                changeKind: "delete", changes: [{path: "/repo/Old.qml", kind: "delete",
                    added: 0, removed: 2, rows: [{kind: "del", text: "x"}, {kind: "del", text: "y"}]}]}
        ]
        page([answer])
        const result = pages.get(0)
        compare(result.progress.count, 5)
        compare(result.progress.get(0).key, "e1")
        compare(result.progress.get(1).key, "e2")
        compare(JSON.parse(result.progress.get(0).changesJson)[0].path, "/repo/same.qml")
        compare(JSON.parse(result.progress.get(1).changesJson)[0].path, "/repo/same.qml")
        compare(result.progress.get(2).hasChanges, false)
        compare(result.progress.get(2).hasFiles, true)
        compare(result.progress.get(2).changeKind, "add")
        compare(JSON.parse(result.progress.get(2).filesJson)[0], "/repo/New.qml")
        compare(result.progress.get(3).key, "r1")
        compare(result.progress.get(4).changeKind, "delete")
        compare(result.progress.get(4).removed, 2)
    }

    /**
     * Обязательный порядок хода: чтение A, пояснение, уточнение пользователя,
     * правка B, тест, итог. Уточнение остаётся внутри хода, не отделяет ранние
     * действия от итога и сохраняет своё место после перезагрузки истории.
     */
    function test_userClarificationKeepsOrder() {
        const answer = row("assistant", "ответ", "runA", "", {sentAt: 40})
        answer.actions = [
            {title: "Read", key: "r1", detail: "A.qml", status: "done", at: 10},
            {anchor: "t1", at: 20},
            {title: "Edit", key: "e1", detail: "B.qml", status: "done", at: 30},
            {title: "Bash", key: "b1", detail: "go test", status: "done", at: 35}
        ]
        const list = [
            row("user", "вопрос", "", "", {sentAt: 1}),
            row("assistant", "пояснение", "runA", "t1", {sentAt: 20}),
            row("user", "уточнение", "runA", "", {inTurn: true, sentAt: 25}),
            answer
        ]
        page(list)
        compare(pages.count, 2)
        compare(pages.get(0).text, "вопрос")
        const result = pages.get(1)
        compare(result.text, "ответ")
        compare(result.actionCount, 3)
        compare(result.progress.count, 5)
        const titles = ["Read", "пояснение", "уточнение", "Edit", "Bash"]
        for (let i = 0; i < titles.length; ++i) {
            compare(result.progress.get(i).title, titles[i])
        }
        compare(result.progress.get(0).detail, "A.qml")
        compare(result.progress.get(1).explanation, true)
        compare(result.progress.get(1).at, 20)
        compare(result.progress.get(2).user, true)
        compare(result.progress.get(2).at, 25)
        compare(result.progress.get(3).detail, "B.qml")
        compare(result.progress.get(4).detail, "go test")
        compare(result.progress.get(3).at, 30)
        compare(result.progress.get(4).at, 35)
        compare(pages.matches("уточнение")[0].step, 2)
        // Повторное открытие приходит той же формой из сохранённого сообщения.
        pages.reset({kind: "history"})
        page(list)
        compare(pages.get(1).progress.count, 5)
        compare(pages.get(1).progress.get(2).user, true)
        compare(pages.get(1).progress.get(4).detail, "go test")
    }

    /**
     * История и снимок одного запуска могут прийти в любом порядке.
     * Повторная сверка не дублирует пояснение и не склеивает одинаковые отправки.
     */
    function test_liveClarifications() {
        failOnWarning(/.*/)

        const intro = row("assistant", "пояснение", "A", "block", {sentAt: 12})
        const first = row("user", "ещё", "A", "", {
            inTurn: true,
            messageId: "first",
            sentAt: 15
        })
        const second = Object.assign({}, first, {messageId: "second"})
        const photo = row("user", "", "A", "", {
            inTurn: true,
            messageId: "photo",
            files: ["снимок, 2.png"],
            sentAt: 25
        })
        const rows = [row("user", "задача"), intro, first, second, photo]
        const turn = {
            runId: "A",
            rows: [intro],
            actions: [
                {dropped: 10},
                {
                    title: "Read",
                    key: "a",
                    at: 10
                },
                {anchor: "block", at: 12},
                {
                    title: "Edit",
                    key: "b",
                    at: 20
                },
                {
                    title: "Bash",
                    key: "c",
                    at: 30
                }
            ]
        }
        const projection = pages.projection

        page(rows)
        projection.expandLive(pages, "B")
        compare(pages.count, 5)
        projection.expandLive(pages, "A")
        compare(pages.count, 1)

        const summary = projection.live(steps, turn)

        compare(summary.dropped, 10)
        compare(summary.actionCount, 3)
        compare(steps.count, 7)
        compare(steps.get(0).title, "Read")
        compare(steps.get(1).title, "пояснение")
        // Сохранённое пояснение получает тот же ключ, что живая строка:
        // syncSteps обновляет делегат на месте, не пересоздавая его.
        compare(steps.get(1).searchKey, "block:block")
        compare(steps.get(2).title, "ещё")
        compare(steps.get(3).title, "ещё")
        verify(steps.get(2).searchKey !== steps.get(3).searchKey)
        compare(steps.get(4).title, "Edit")
        compare(steps.get(5).attachments.get(0).fileName, "снимок, 2.png")
        compare(steps.get(6).title, "Bash")

        pages.refresh()
        page(rows)
        projection.live(steps, turn)
        compare(steps.count, 7)
        compare(pages.count, 1)
        projection.expandLive(pages, "")
        compare(pages.count, 5)
        compare(pages.matches("ещё").length, 2)
        compare(pages.matches("2.png")[0].index, 4)

        projection.expandLive(pages, "A")
        pages.rememberOpened("A", true)
        pages.refresh()
        page(rows.concat(row("assistant", "итог", "A", "", {actions: turn.actions})))
        compare(projection.liveRows, null)
        compare(pages.count, 2)
        verify(pages.get(1).opened)
        compare(pages.get(1).progress.count, steps.count)
        compare(pages.matches("ещё").length, 2)
        compare(pages.matches("2.png")[0].step, 5)
        projection.expandLive(pages, "")
        compare(pages.count, 2)
        steps.clear()
    }

    /**
     * Последнее окно длинного хода может целиком состоять из уточнений.
     * Возвращаем их по исходным позициям, не переходя через системную запись.
     */
    function test_liveClarificationPages() {
        failOnWarning(/.*/)

        const projection = pages.projection
        const first = row("user", "первое", "A", "", {inTurn: true})
        const last = row("user", "последнее", "A", "", {inTurn: true})

        projection.expandLive(pages, "A")
        source.received({
            rows: [last],
            cursor: "older",
            window: {offset: 3}
        })
        compare(pages.count, 0)
        compare(projection.liveRows.length, 1)

        pages.fetch(true)
        page([row("user", "раньше", "A", "", {inTurn: true}), row("system", "граница"), first])
        compare(pages.count, 2)
        compare(pages.get(0).text, "раньше")
        compare(projection.liveRows.length, 2)
        compare(projection.liveRows[0].searchPosition, 2)
        compare(projection.liveRows[1].searchPosition, 3)
        projection.expandLive(pages, "")
        compare(pages.count, 4)
        compare(pages.get(2).text, "первое")
        compare(pages.get(3).text, "последнее")
        projection.expandLive(pages, "A")
        pages.reset({kind: "history"})
        page([row("user", "другой чат")])
        projection.expandLive(pages, "")
        compare(pages.count, 1)
        compare(pages.get(0).text, "другой чат")
    }

    /**
     * Раскрытый ход не закрывается при обновлении ленты и после перехода
     * от живой строки к сохранённому ответу.
     */
    function test_rememberOpened() {
        const first = row("assistant", "ответ", "A")
        first.actions = [{title: "Read", key: "r", status: "done", at: 1}]
        page([first])
        compare(pages.get(0).opened, false)
        pages.rememberOpened("A", true)
        page([first])
        compare(pages.get(0).opened, true)
        pages.rememberOpened("A", false)
        pages.setProperty(0, "opened", false)
        page([first])
        compare(pages.get(0).opened, false)
    }

    /**
     * Ответ не забирает пояснения из другого запуска и не перескакивает
     * через уточнение человека или ошибку. Неизвестные строки остаются видимыми.
     */
    function test_boundaries() {
        const list = [
            row("assistant", "проверка", "A", "1"),
            row("user", "уточнение", "A"),
            row("assistant", "ответ", "A"),
            row("assistant", "сбой", "B", "2"),
            row("error", "ошибка", "B"),
            row("assistant", "другой ход", "C", "3"),
            row("assistant", "ответ", "D"),
            row("assistant", "старый", "", "4"),
            row("assistant", "итог"),
            row("assistant", "пишет", "E", "5")
        ]
        page(list)
        compare(pages.count, list.length)
        for (let i = 0; i < list.length; ++i) {
            compare(pages.get(i).text, list[i].text)
        }
    }

    /**
     * При нескольких продолжениях в одной группе накапливаются все пояснения.
     * Новый снимок не должен унаследовать границу предыдущего разговора.
     */
    function test_severalPages() {
        const answerRow = row("assistant", "итог", "A")
        answerRow.actions = [{dropped: 5}]
        page([row("assistant", "второе", "A", "2"), answerRow], "older")
        pages.fetch(true)
        page([row("assistant", "первое", "A", "1")], "more")
        compare(pages.count, 1)
        compare(pages.get(0).dropped, 5)
        compare(pages.get(0).progress.count, 2)
        compare(pages.get(0).progress.get(0).title, "первое")

        pages.reset({kind: "history"})
        page([row("assistant", "заново", "A", "3")])
        compare(pages.count, 1)
        compare(pages.get(0).text, "заново")
    }

    /**
     * Якорь снимается до изменения модели: сигнал о порции уходит раньше
     * вставки строк, а очистка ленты и первое чтение сообщают о сбросе.
     */
    function test_beforeChange() {
        const order = []
        const before = change => order.push(change + ":" + pages.count)
        const after = continuation => order.push("loaded" + continuation + ":" + pages.count)
        pages.beforeChange.connect(before)
        pages.loaded.connect(after)
        page([row("assistant", "итог", "A")], "older")
        compare(order, ["reset:0", "loadedfalse:1"])
        order.length = 0
        pages.fetch(true)
        page([row("user", "вопрос")])
        compare(order, ["prepend:1", "loadedtrue:2"])
        pages.beforeChange.disconnect(before)
        pages.loaded.disconnect(after)
    }

    /**
     * Повторный вызов во время полёта не отправляется: одна порция на курсор.
     * Отказ продолжения сохраняет строки и прежний курсор для явного повтора,
     * ошибка expired тоже не стирает ленту.
     */
    function test_singleRequest() {
        paged.reset({kind: "history", chatId: "c"})
        channel.requests.length = 0
        channel.received({rows: [row("assistant", "итог")], cursor: "5"})
        compare(paged.count, 1)
        paged.fetch(true)
        paged.fetch(true)
        compare(channel.requests, ["5"])
        compare(paged.loading, true)
        channel.received({error: "offline"})
        compare(paged.failure, "offline")
        compare(paged.loading, false)
        compare(paged.count, 1)
        compare(paged.cursor, "5")
        paged.fetch(true)
        compare(channel.requests, ["5", "5"])
        channel.received({rows: [row("user", "вопрос")], cursor: ""})
        compare(paged.failure, "")
        compare(paged.count, 2)
        compare(paged.cursor, "")
        paged.fetch(true)
        compare(channel.requests, ["5", "5"])
        paged.reset({kind: "history", chatId: "c"})
        channel.requests.length = 0
        channel.received({rows: [row("assistant", "итог")], cursor: "7"})
        paged.fetch(true)
        channel.received({error: "expired"})
        compare(paged.failure, "expired")
        compare(paged.count, 1)
        compare(paged.cursor, "7")
    }

    /**
     * Сверка, отложенная на время догрузки, не должна убирать явный повтор
     * при ошибке. Проверяем оба пути ответа и смену поколения истории.
     */
    function test_preserveRetry() {
        for (const hash of ["a", "b"]) {
            paged.reset({kind: "history", chatId: "c"})
            const snapshot = {
                rows: [row("assistant", "итог")], cursor: "5",
                window: {offset: 5, end: 6, baseHash: "a", historyEpoch: 1}
            }
            channel.received(snapshot)
            paged.fetch(true)
            paged.refresh()
            channel.received({error: "offline"})
            verify(paged.refreshing)
            channel.received(Object.assign({}, snapshot, {
                window: Object.assign({}, snapshot.window, {baseHash: hash})
            }))
            compare(paged.failure, "offline")
            compare(paged.cursor, "5")
            paged.refresh()
            channel.received({rows: [], window: {offset: 0, end: 0, historyEpoch: 2}})
            compare(paged.failure, "")
            compare(paged.count, 0)
        }
    }

    /**
     * Фоновая сверка уступает намерению догрузить: текущий снимок отменяется,
     * продолжение читается сразу, а сверка повторяется после его ответа.
     */
    function test_refreshYieldsToFetch() {
        paged.reset({kind: "history", chatId: "c"})
        channel.requests.length = 0
        channel.received({rows: [row("assistant", "итог")], cursor: "5"})
        paged.keepPosition = true
        paged.refresh()
        compare(paged.refreshing, true)
        paged.fetch(true)
        compare(paged.refreshing, false)
        compare(paged.refreshPending, true)
        compare(channel.requests, ["", "5"])
        channel.received({rows: [row("user", "вопрос")], cursor: ""})
        compare(paged.count, 2)
        compare(paged.refreshPending, false)
        // Сверка перечитывает окно с начала: обе строки остаются на местах.
        compare(channel.requests, ["", "5", ""])
        channel.received({rows: [row("user", "вопрос"), row("assistant", "итог")],
            window: {offset: 0, end: 2}})
        compare(paged.count, 2)
        compare(paged.get(0).text, "вопрос")
    }
}
