import QtQuick
import QtTest
import "../../client/ui/state" as State
import "../../client/ui/modules/chats" as Chats

TestCase {
    id: test
    name: "ChatReadMark"

    component Reader: QtObject {
        property var last: null
        property int calls: 0
        signal received(var page)

        function fetch(request) {
            last = request
            calls++
        }

        function reset() {
            last = null
        }
    }

    // Независимая очередь, как у PageReader.independent: смена порта отзывает чтение.
    component Channel: QtObject {
        property int port: pen.port
        property var last: null
        property int calls: 0
        signal received(var page)
        signal invalidated()

        function fetch(request) {
            last = request
            calls++
        }

        function reset() {
            invalidated()
        }

        onPortChanged: reset()
    }

    // Общий канал записи сессии умеет создавать независимые очереди.
    QtObject {
        id: pen
        signal received(var page)
        property int port: 8140
        property var last: null
        property int calls: 0
        property Component factory: Component {
            Channel {}
        }

        function fetch(request) {
            last = request
            calls++
        }

        function reset() {
            last = null
        }

        function independent(owner) {
            return factory.createObject(owner)
        }
    }

    Reader { id: historyReader }
    Reader { id: listReader }
    Reader { id: registry }
    QtObject {
        id: monitors
        property Component factory: Component {
            Reader {}
        }
        function independent(owner) {
            return factory.createObject(owner)
        }
    }

    Chats.Pages {
        id: list
        reader: listReader
    }

    Chats.Pages {
        id: history
        reader: historyReader
    }

    Chats.DraftStore {
        id: draftStore
        port: 8140
    }

    State.Catalog {
        id: directory
        reader: registry
        workspaceReader: Reader {}
    }

    Chats.ChatSession {
        id: session
        history: history
        writer: pen
        monitor: monitors
        receiptReader: monitors
        inTurnReady: true
        live: null
        drafts: draftStore
        catalog: directory
        canSend: true
        compactWindow: 1000
    }

    Chats.ChatReadMark {
        id: mark
        reader: pen
        session: session
        pages: history
        port: 8140
        connected: true
        foreground: true
        visible: true
        atEnd: true
        onRefreshList: list.refresh()
    }

    SignalSpy {
        id: listed
        target: mark
        signalName: "refreshList"
    }

    // Независимый канал отметки: запросы читаются напрямую, без общей очереди записи.
    readonly property var own: mark.own

    function head(revision, unread, id = "a") {
        return {id, revision, unread, title: "Тема", pinned: false, archived: false}
    }

    function message(text, role = "user") {
        return {
            role, text, files: [], actions: [], changed: "", runId: role === "assistant" ? "run" : "",
            blockId: "", provider: "", modelName: "", actualModel: "", sentAt: 1, stopped: false,
            startedAt: 0
        }
    }

    /**
     * Окно истории отвечает на последний запрос читателя. Та же база обновляет
     * только шапку, иная заменяет реплики.
     */
    function deliver(revision, unread, rows, hash = "one") {
        historyReader.received({
            chat: head(revision, unread, history.query.chatId),
            rows,
            cursor: "",
            window: {offset: 0, end: rows.length, baseHash: hash, historyEpoch: 0}
        })
        // Решение принимается после показа ленты, в следующем проходе событий.
        wait(1)
    }

    function conversation() {
        return [message("вопрос"), message("ответ", "assistant")]
    }

    function open(revision = 4, unread = true, id = "a") {
        session.open({id}, false)
        compare(historyReader.last.chatId, id)
        deliver(revision, unread, conversation())
    }

    function answer(revision, id = "a") {
        own.received({chat: head(revision, false, id)})
    }

    /**
     * Каждый сценарий начинает с закрытой переписки и пустой очереди записи.
     * Список получает отдельные ответы, чтобы видеть счётчик и фильтр.
     */
    function init() {
        failOnWarning(/.*/)
        mark.pending = null
        mark.attempts = 0
        mark.held = ""
        mark.heldReply = ""
        mark.handled = ""
        mark.connected = true
        mark.foreground = true
        mark.visible = true
        mark.atEnd = true
        pen.port = 8140
        mark.port = 8140
        session.connected = true
        session.live = null
        session.action = null
        session.turns = []
        session.notes = []
        session.clear()
        draftStore.entries = {}
        listed.clear()
        pen.calls = 0
        pen.last = null
        own.calls = 0
        own.last = null
        historyReader.calls = 0
        list.reset({kind: "list", filter: "unread"})
        listReader.received({
            rows: [{id: "a", title: "Тема", previewSource: "", updatedAt: 1, pinned: false,
                unread: true, hasDraft: false}],
            cursor: "",
            summary: {active: 1, archived: 0, unread: 1}
        })
        listReader.calls = 0
        listReader.last = null
    }

    function cleanup() {
        session.clear()
        list.reset({})
    }

    /**
     * Непрочитанный чат отмечается после показа истории: один запрос с ревизией
     * ленты, шапка сессии получает новую ревизию, список перечитывается для
     * жирности, времени, счётчика и фильтра. Общая очередь записи не занята.
     */
    function test_openUnread() {
        open()
        compare(own.calls, 1)
        compare(own.last, {module: "chats", kind: "unread", chatId: "a", value: false, revision: 4})
        verify(!session.busy && session.action === null)
        verify(session.canPost && session.writable)
        compare(pen.calls, 0)
        compare(session.selected.unread, true)

        answer(5)
        compare(session.selected.unread, false)
        compare(session.selected.revision, 5)
        compare(session.selected.title, "Тема")
        compare(listed.count, 1)
        compare(listReader.last.kind, "list")
        compare(listReader.last.filter, "unread")
        listReader.received({rows: [], cursor: "", summary: {active: 1, archived: 0, unread: 0}})
        compare(list.count, 0)
        compare(list.summary.unread, 0)
        compare(own.calls, 1)
        verify(!session.busy)
    }

    /**
     * Прочтённый чат не получает повторных запросов при сверах того же состояния.
     * Список не перечитывается, пока метка на сервере уже снята.
     */
    function test_alreadyRead() {
        open(4, false)
        compare(own.calls, 0)

        history.refresh()
        deliver(5, false, [message("вопрос")], "two")
        history.refresh()
        deliver(6, false, [], "two")

        compare(own.calls, 0)
        compare(listed.count, 0)
    }

    /**
     * Свернутое окно, другой раздел, компактный список и прокрутка вверх не дают
     * отметить чат. Возврат в окно, показ переписки и прокрутка к концу решают заново.
     */
    function test_conditions() {
        mark.foreground = false
        open()
        compare(own.calls, 0)
        mark.foreground = true
        compare(own.calls, 1)
        answer(5)

        session.clear()
        mark.visible = false
        open(6, true)
        compare(own.calls, 1)
        mark.visible = true
        compare(own.calls, 2)
        answer(7)

        session.clear()
        mark.atEnd = false
        open(8, true)
        compare(own.calls, 2)
        mark.atEnd = true
        compare(own.calls, 3)
        answer(9)
        compare(session.selected.revision, 9)
    }

    /**
     * Ревизию прочтения даёт показанная лента, а не более свежая шапка карточки.
     * Подтверждение не откатывает новую шапку и не повторяет запись того же
     * состояния; следующая показанная ревизия снова оценивается и читается.
     */
    function test_shownRevision() {
        mark.atEnd = false
        open(4, true)
        session.selected = Object.assign({}, session.selected, {revision: 9})
        mark.atEnd = true
        compare(own.calls, 1)
        compare(own.last.revision, 4)

        answer(5)
        compare(session.selected.unread, true)
        compare(session.selected.revision, 9)
        compare(own.calls, 1)
        compare(listed.count, 1)

        history.refresh()
        deliver(9, true, conversation().concat([message("показанный ответ", "assistant")]), "two")
        compare(own.calls, 2)
        compare(own.last.revision, 9)
        answer(10)
        compare(session.selected.unread, false)
        compare(session.selected.revision, 10)
    }

    /**
     * Новый ответ в фоновом окне остаётся непрочитанным. Возвращение в активное
     * окно оценивает уже показанную ревизию и отмечает её одним запросом.
     */
    function test_backgroundReply() {
        open(4, false)
        compare(own.calls, 0)
        mark.foreground = false
        history.refresh()
        deliver(5, true, conversation().concat([message("фоновый ответ", "assistant")]), "two")
        compare(session.selected.unread, true)
        compare(own.calls, 0)
        mark.foreground = true
        compare(own.calls, 1)
        compare(own.last.revision, 5)
        answer(6)
        compare(session.selected.unread, false)
        compare(session.selected.revision, 6)
    }

    /**
     * Пока идёт сверка ленты, решение по старой шапке не принимается: прочтение
     * ждёт показа новой ревизии, а возврат окна оценивает её сразу после показа.
     */
    function test_refreshBeforeWindow() {
        mark.foreground = false
        open(4, true)
        compare(own.calls, 0)
        history.refresh()
        mark.foreground = true
        compare(own.calls, 0)
        deliver(5, true, conversation().concat([message("новый ответ", "assistant")]), "two")
        compare(own.calls, 1)
        compare(own.last.revision, 5)
        answer(6)
        compare(session.selected.unread, false)
    }

    /**
     * Отказ записи прежнего чата не включает паузу для чата, открытого после
     * быстрого переключения: его запись уходит сразу.
     */
    function test_switchError() {
        open(4, true, "a")
        open(7, true, "b")
        compare(own.calls, 1)
        own.received({error: "offline"})
        compare(own.calls, 2)
        compare(own.last.chatId, "b")
        compare(own.last.revision, 7)
        verify(!mark.retry.running)
        compare(mark.attempts, 0)
        answer(8, "b")
        compare(session.selected.unread, false)
        compare(session.selected.revision, 8)
    }

    /**
     * Во время чтения ранних сообщений новый ответ остаётся непрочитанным.
     * Возврат к концу ленты отмечает его с ревизией уже показанной истории.
     */
    function test_readingEarlier() {
        mark.atEnd = false
        open()
        compare(own.calls, 0)
        history.refresh()
        deliver(5, true, conversation().concat([message("новый ответ", "assistant")]), "two")
        compare(session.selected.unread, true)
        compare(own.calls, 0)
        mark.atEnd = true
        compare(own.calls, 1)
        compare(own.last.revision, 5)
        answer(6)
        compare(session.selected.unread, false)
    }

    /**
     * Ошибка или незавершённая загрузка истории не даёт отметки. Повторная
     * успешная загрузка запускает её.
     */
    function test_historyFailure() {
        session.open({id: "a"}, false)
        verify(history.loading)
        historyReader.received({error: "offline"})
        compare(history.failure, "offline")
        compare(own.calls, 0)
        history.fetch(false)
        deliver(4, true, [message("вопрос")])
        compare(history.failure, "")
        compare(own.calls, 1)
        answer(5)
    }

    /**
     * Новый ответ в видимом чате читается сразу после сверки: событие ведёт
     * к обновлению ленты, а оно — к одной записи с новой ревизией.
     */
    function test_newReply() {
        open()
        answer(5)
        history.refresh()
        deliver(6, true, conversation().concat([message("ещё ответ", "assistant")]), "two")
        compare(own.calls, 2)
        compare(own.last.revision, 6)
        answer(7)
        compare(session.selected.unread, false)
        compare(session.selected.revision, 7)
        compare(history.count, 3)
    }

    /**
     * Серия событий во время записи не дублирует запрос. После подтверждения
     * повторные сверки того же прочитанного состояния не создают новых записей.
     */
    function test_repeatedEvents() {
        open()

        for (let i = 0; i < 3; ++i) {
            history.refresh()
            deliver(4, true, [], "one")
        }

        compare(own.calls, 1)
        verify(mark.pending)
        answer(5)
        compare(session.selected.unread, false)

        for (let i = 0; i < 3; ++i) {
            history.refresh()
            deliver(5, false, [], "one")
        }

        compare(own.calls, 1)
        compare(session.selected.revision, 5)
    }

    /**
     * Ответ, пришедший во время записи, меняет ревизию: конфликт заставляет
     * перечитать ленту, и только показ нового ответа даёт повторную запись.
     */
    function test_replyDuringPatch() {
        open()

        const rows = conversation().concat([message("новый ответ", "assistant")])

        history.refresh()
        deliver(5, true, rows, "two")
        compare(own.calls, 1)
        own.received({error: "expired"})
        compare(session.selected.unread, true)
        compare(historyReader.last.cursor, "")
        deliver(5, true, rows, "two")
        compare(own.calls, 2)
        compare(own.last.revision, 5)
        answer(6)
        compare(session.selected.unread, false)
        compare(session.selected.revision, 6)
        compare(mark.attempts, 0)
    }

    /**
     * Устойчивый отказ записи не превращается в очередь запросов: повтор идёт
     * после паузы и снимает метку, когда сервер снова доступен.
     */
    function test_writeRecovery() {
        open()
        own.received({error: "offline"})
        compare(mark.pending, null)
        compare(session.selected.unread, true)
        wait(300)
        compare(own.calls, 1)
        tryCompare(own, "calls", 2, 4000)
        compare(own.last.revision, 4)
        answer(5)
        compare(session.selected.unread, false)
        compare(mark.attempts, 0)
        wait(1600)
        compare(own.calls, 2)
    }

    /**
     * Быстрое переключение не путает карточки: пока идёт запись первого чата,
     * второй ждёт его ответа, а запоздалая шапка не попадает в выбранный чат.
     */
    function test_switchChats() {
        open(4, true, "a")
        open(7, true, "b")
        compare(own.calls, 1)
        answer(5)
        compare(session.chatId, "b")
        compare(session.selected.unread, true)
        compare(session.selected.revision, 7)
        compare(own.calls, 2)
        compare(own.last.chatId, "b")
        compare(own.last.revision, 7)
        answer(8, "b")
        compare(session.selected.unread, false)
        compare(session.selected.revision, 8)
        compare(listed.count, 2)
    }

    /**
     * Ручная отметка «не прочитано» в открытом чате сохраняется при сверках
     * истории до следующего ответа или повторного открытия.
     */
    function test_manualHold() {
        open()
        answer(5)
        compare(session.selected.unread, false)

        session.perform("unread", {value: true})
        compare(pen.last.kind, "unread")
        compare(pen.last.value, true)
        compare(pen.last.revision, 5)
        pen.received({chat: head(6, true)})
        verify(!session.busy)
        // Сессия сама запросила сверку ленты: та же база обновляет только шапку.
        compare(historyReader.last.cursor, "")
        deliver(6, true, conversation(), "one")
        compare(session.selected.unread, true)
        compare(own.calls, 1)

        history.refresh()
        deliver(7, true, conversation().concat([message("следующий ответ", "assistant")]), "two")
        compare(own.calls, 2)
        compare(own.last.revision, 7)
        answer(8)
        compare(session.selected.unread, false)

        session.perform("unread", {value: true})
        pen.received({chat: head(9, true)})
        deliver(9, true, [], "two")
        compare(session.selected.unread, true)
        compare(own.calls, 2)
        session.open({id: "a"}, false)
        deliver(9, true, conversation().concat([message("следующий ответ", "assistant")]))
        compare(own.calls, 3)
        answer(10)
        compare(session.selected.unread, false)
    }

    /**
     * Ручная отметка берёт отпечаток показанной ленты в момент действия, а не
     * запоздалую сверку: тот же ответ после неё не снимает отметку.
     */
    function test_manualHoldStaleReply() {
        open(4, false)
        compare(own.calls, 0)
        mark.reply = ""
        session.perform("unread", {value: true})
        compare(pen.last.kind, "unread")
        compare(pen.last.value, true)
        pen.received({chat: head(5, true)})
        deliver(5, true, conversation(), "one")
        compare(session.selected.unread, true)
        compare(own.calls, 0)
        verify(mark.heldHere)

        history.refresh()
        deliver(6, true, conversation().concat([message("следующий ответ", "assistant")]), "two")
        compare(own.calls, 1)
        compare(own.last.revision, 6)
        answer(7)
        compare(session.selected.unread, false)
    }

    /**
     * Смена машины отзывает запись прежнего порта. Новое подключение отмечает
     * чат только после нового открытия переписки.
     */
    function test_connectionChange() {
        open()
        pen.port = 8141
        mark.port = 8141
        compare(mark.pending, null)
        compare(own.port, 8141)
        compare(own.calls, 1)
        session.clear()
        open(4, true)
        compare(own.calls, 2)
        answer(5)
        compare(session.selected.revision, 5)
    }

    /**
     * Отправка во время автоматической записи идёт своей очередью, а сразу
     * после подтверждения использует новую ревизию и не встречает отказа.
     */
    function test_sendAfterRead() {
        open()
        session.perform("send", {text: "вопрос", files: []})
        compare(pen.last.kind, "send")
        compare(pen.last.revision, 4)
        answer(5)
        compare(session.selected.revision, 5)
        pen.received({turnId: "turn", state: "running"})
        verify(session.running && !session.turn.pending)
        session.follow("poll")
        session.turn.reader.received({state: "done"})
        verify(!session.running)
        deliver(6, false, conversation(), "two")

        draftStore.put("a", "сразу после прочтения", [])
        session.perform("send", draftStore.get("a"))
        compare(pen.last.kind, "send")
        compare(pen.last.revision, 6)
        pen.received({error: "incompatible"})
        compare(draftStore.get("a").text, "сразу после прочтения")
        compare(own.calls, 1)
    }
}
