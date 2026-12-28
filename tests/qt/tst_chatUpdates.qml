import QtQuick
import QtTest
import "../../client/ui/state" as State
import "../../client/ui/modules/chats" as Chats

TestCase {
    id: test
    name: "ChatUpdates"

    component Reader: QtObject {
        property int calls: 0
        property var last: null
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
        property int calls: 0
        property var last: null
        signal received(var page)
        signal invalidated()

        function fetch(request) {
            last = request
            calls++
        }

        function reset() {
            last = null
            invalidated()
        }

        function usePort(number) {
            reset()
        }
    }

    // Общий канал записи сессии умеет создавать независимые очереди.
    QtObject {
        id: pen
        signal received(var page)
        property int calls: 0
        property var last: null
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

    Reader { id: stream }
    Reader { id: listReader }
    Reader { id: historyReader }
    Reader { id: registry }
    QtObject {
        id: monitors
        property Component factory: Component { Reader {} }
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

    Chats.ChatUpdates {
        id: sync
        feed: stream
        active: false
        historyVisible: true
        port: 8140
        list: list
        history: history
        onRemoved: id => {
            drafts.put(id, "", [])
            if (id === chatId) {
                history.reset({})
            }
        }
    }

    Chats.DraftStore {
        id: drafts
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
        drafts: drafts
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
    }

    readonly property var own: mark.own

    function head(id) {
        return {
            id, title: id, previewSource: "превью", updatedAt: 1,
            pinned: false, unread: false, hasDraft: false
        }
    }

    function message(text, role = "user") {
        return {
            role, text, files: [], actions: [], results: [], changed: "", runId: "",
            provider: "", modelName: "", actualModel: "", sentAt: 1, stopped: false
        }
    }

    /**
     * Курсор снабжён границей до группировки, как в выдаче Go.
     * Порции намеренно маленькие, чтобы проверить стык нескольких запросов.
     */
    function deliver(revision, rows, offset = 0, hash = "", epoch = 0, unread = false) {
        historyReader.received({
            chat: {id: "a", revision, unread},
            rows,
            cursor: offset ? "before" + offset : "",
            window: {offset, end: offset + rows.length, baseHash: hash, historyEpoch: epoch}
        })
    }

    function init() {
        failOnWarning(/.*/)
        sync.port = 8140
        sync.historyVisible = true
        sync.active = true
        history.keepPosition = false
        mark.pending = null
        mark.attempts = 0
        mark.held = ""
        mark.heldReply = ""
        mark.handled = ""
        mark.foreground = true
        mark.visible = true
        mark.atEnd = true
        list.reset({kind: "list", filter: "unread", project: "x", search: "пример"})
        listReader.received({rows: [head("a"), head("b")], cursor: ""})
        history.reset({kind: "history", chatId: "a"})
        deliver(1, [message("первое")], 0, "one")
        listReader.calls = 0
        historyReader.calls = 0
        own.calls = 0
        own.last = null
        pen.calls = 0
        pen.last = null
    }

    /**
     * Сбрасываем и ожидающий повтор списка, и подписку на события.
     * Следующий сценарий начинает с уже подтверждённых карточек.
     */
    function cleanup() {
        sync.active = false
        sync.creating = false
        session.clear()
        list.initialList = false
        list.reset({})
    }

    /**
     * Вставка сохраняет закрепление, приоритет ожидания и границу серверной страницы.
     * Повторное подтверждение не должно удвоить строку или счётчик.
     */
    function test_createdCard() {
        const pinned = head("pinned")
        const created = head("new")
        const waiting = new Set(["waiting"])

        created.updatedAt = 10
        created.revision = 1
        pinned.pinned = true
        list.reset({kind: "list"})
        listReader.received({
            rows: [pinned, head("waiting"), head("old")],
            summary: {
                active: 4,
                archived: 7,
                unread: 2
            },
            cursor: "more"
        })
        listReader.calls = 0

        list.addCreated(created, waiting)
        list.addCreated(created, waiting)
        compare(listReader.calls, 0)
        compare(list.count, 4)
        compare(list.get(2).id, "new")
        compare(list.get(3).id, "old")
        compare(list.summary.active, 5)
        compare(list.summary.archived, 7)
        compare(list.summary.unread, 2)

        list.fetch(true)
        compare(listReader.last.cursor, "more")
        listReader.received({rows: [head("last")]})
        compare(list.count, 5)
        compare(list.get(4).id, "last")
    }

    /**
     * Следующая фоновая сверка читает прежнее число страниц. Добавленная
     * локально строка сама по себе не запрашивает следующую порцию.
     */
    function test_createdCardDepth() {
        const created = head("new")

        created.revision = 1
        list.reset({kind: "list"})
        listReader.received({
            rows: [head("old")],
            cursor: "oldNext"
        })
        list.addCreated(created, new Set())
        listReader.calls = 0

        list.refresh()
        listReader.received({
            rows: [created],
            cursor: "newNext"
        })
        compare(listReader.calls, 1)
        compare(list.cursor, "newNext")
        compare(list.count, 1)
    }

    function creation(id, revision = 1) {
        return {
            id,
            history: true,
            revision
        }
    }

    /**
     * Первая ревизия может прийти до ответа записи или после него.
     * Следующая ревизия того же разговора требует независимой сверки.
     */
    function test_creationEcho() {
        const event = creation("new")

        sync.creating = true
        stream.received(event)
        verify(!sync.cards.running)
        sync.creating = false
        sync.confirmCreation(event)
        wait(0)
        stream.received(event)
        verify(!sync.cards.running)
        compare(listReader.calls, 0)

        stream.received(creation("new", 2))
        verify(sync.cards.running)
    }

    /**
     * Пока окно ждёт запись, чат мог создать другой клиент. При отказе
     * или подтверждении другого ключа отложенное событие остаётся в силе.
     */
    function test_foreignCreation() {
        sync.creating = true
        stream.received(creation("other"))
        sync.creating = false
        sync.confirmCreation(creation("new"))
        tryCompare(listReader, "calls", 1)
        stream.received(creation("new"))
        verify(!sync.cards.running)
        stream.received({
            id: "new",
            history: true,
            gone: true
        })
        verify(sync.cards.running)
    }

    /**
     * При потере подтверждения восстанавливаем карточку через поток.
     * Проверку протокола прежнего подключения после обрыва не используем.
     */
    function test_unconfirmedCreation() {
        list.reset({kind: "list"})
        listReader.received({
            rows: [],
            turnReady: true
        })
        verify(sync.listVerified)
        sync.creating = true
        stream.received(creation("new"))
        sync.creating = false
        tryVerify(() => sync.cards.running)

        stream.received({error: "offline"})
        verify(!sync.listVerified)
    }

    /**
     * Первый вход в поток запускает выдачу для новой машины. Повторный вход
     * обязан сверить уже показанные данные, включая события за время обрыва.
     */
    function test_firstSync() {
        sync.port = -3
        verify(sync.starting)
        stream.received({sync: true})
        verify(!sync.starting)
        verify(!sync.cards.running)
        stream.received({sync: true})
        verify(sync.cards.running)
        sync.port = -4
        verify(!sync.cards.running && sync.starting)
        stream.received({error: "offline"})
        verify(!sync.starting && sync.retry.running)
        sync.port = -5
        verify(sync.starting)
        tryCompare(sync, "starting", false)
        stream.received({sync: true})
        verify(sync.cards.running)
    }

    /**
     * Первый обрыв не превращает ожидаемый список в пустой или ошибочный.
     * Повтор подхватывает обновление за время ожидания и показывает реальную ошибку.
     */
    function test_firstListRetry() {
        list.initialList = true
        list.reset({kind: "list"})
        listReader.received({error: "offline"})
        verify(list.loading)
        compare(list.failure, "")
        list.refresh()
        tryCompare(listReader, "calls", 2)
        listReader.received({error: "offline"})
        compare(listReader.calls, 2)
        verify(!list.loading)
        compare(list.failure, "offline")
        list.retry()
        listReader.received({rows: []})
        compare(list.failure, "")
        verify(!list.loading && !list.refreshing)
    }

    /**
     * Смена выборки отменяет отложенный запрос. Отказ доступа виден сразу,
     * а фоновая сверка после успешного старта сохраняет карточки.
     */
    function test_cancelFirstListRetry() {
        list.initialList = true
        list.reset({kind: "list"})
        listReader.received({error: "offline"})
        verify(list.loading)
        list.reset({kind: "list", project: "next"})
        listReader.received({error: "access"})
        compare(list.failure, "access")
        wait(1000)
        compare(listReader.calls, 2)
        list.retry()
        listReader.received({rows: [head("b")]})
        list.initialList = false
        list.refresh()
        listReader.received({error: "offline"})
        compare(list.failure, "")
        compare(list.get(0).id, "b")
        verify(!list.loading)
    }

    /**
     * Фильтр остаётся серверным даже при изменении порядка карточек.
     * В открытый разговор не приходят данные другого чата.
     */
    function test_otherChat() {
        compare(stream.last, {module: "chats", kind: "watch"})
        stream.received({id: "b", history: true})
        tryCompare(listReader, "calls", 1)
        compare(historyReader.calls, 0)
        compare(listReader.last.search, "пример")
        compare(listReader.last.filter, "unread")
        compare(listReader.last.project, "x")
        listReader.received({rows: [head("b"), head("c"), head("a")], summary: {unread: 3}})
        compare(list.count, 3)
        compare(list.get(0).id, "b")
        compare(list.get(2).id, "a")
        compare(list.summary.unread, 3)
        compare(history.chat.id, "a")
    }

    /**
     * Запоздавший каталог не меняет ревизию истории или карточек.
     * Отдельный сигнал сверяет только открытый разговор.
     */
    function test_lateCommandCatalog() {
        stream.received({id: "b", commandCatalog: true})
        stream.received({id: "a", commandCatalog: true})
        tryCompare(historyReader, "calls", 1)
        compare(historyReader.last.chatId, "a")
        wait(500)
        compare(listReader.calls, 0)
    }

    /**
     * Серия во время медленного запроса приводит ровно к одному догоняющему
     * чтению. Старая версия не вызывает отдельной загрузки истории.
     */
    function test_burst() {
        for (let i = 2; i < 20; ++i) {
            stream.received({id: "a", history: true, revision: i})
        }
        tryCompare(historyReader, "calls", 1)
        verify(history.refreshing && !history.loading)
        compare(history.get(0).text, "первое")
        stream.received({id: "a", history: true, revision: 20})
        stream.received({id: "a", history: true, revision: 21})
        tryCompare(history, "refreshPending", true)
        deliver(19, [message("первое"), message("второе")])
        compare(historyReader.calls, 2)
        deliver(21, [message("первое"), message("второе"), message("ответ", "assistant")])
        stream.received({id: "a", history: true, revision: 20})
        wait(260)
        compare(historyReader.calls, 2)
        compare(history.count, 3)
        compare(history.chat.revision, 21)
        compare(history.get(2).text, "ответ")
    }

    /**
     * Не теряем предыдущую страницу и раскрытие при приходе ответа снизу.
     * Очищенная история не получает предыдущее содержимое и старый курсор.
     */
    function test_readingEarlier() {
        history.keepPosition = true
        history.setProperty(0, "opened", true)
        history.refresh()
        deliver(2, [message("второе")], 1, "two")
        compare(historyReader.last.cursor, "before1")
        compare(historyReader.last.limit, 1)
        compare(history.chat.revision, 1)
        compare(history.count, 1)
        deliver(2, [message("первое")], 0, "two")
        compare(history.chat.revision, 2)
        compare(history.count, 2)
        verify(history.get(0).opened)
        history.refresh()
        deliver(3, [message("второе")], 1, "two")
        compare(history.count, 2)
        compare(history.cursor, "")
        compare(history.chat.revision, 3)
        history.refresh()
        deliver(4, [], 0, "empty", 1)
        compare(history.count, 0)
        compare(history.cursor, "")
    }

    /**
     * Даже когда до открытого отрезка есть ещё много страниц, одно добавление
     * запрашивает ровно сдвинутую строку. Курсор для ручной подгрузки остаётся.
     */
    function test_preserveRange() {
        history.fetch(false)
        deliver(2, [message("первое"), message("второе")], 200, "two")
        history.keepPosition = true
        history.refresh()
        deliver(3, [message("второе"), message("третье")], 201, "three")
        compare(historyReader.last.limit, 1)
        deliver(3, [message("первое")], 200, "three")
        compare(history.firstOffset, 200)
        compare(history.cursor, "before200")
        compare(history.count, 3)
        compare(history.get(0).text, "первое")
        compare(history.get(2).text, "третье")
    }

    /**
     * Первый снимок уже прочитан, но между запросами пропала страница.
     * Не показываем разорванную историю и не продолжаем ошибочный курсор.
     */
    function test_discontinuousUpdate() {
        history.keepPosition = true
        history.refresh()
        deliver(2, [message("новое")], 2, "two")
        compare(historyReader.last.cursor, "before2")
        deliver(2, [message("начало")], 0, "two")
        verify(!history.refreshing && sync.repair.running)
        compare(history.chat.revision, 1)
        compare(history.count, 1)
        compare(history.get(0).text, "первое")
        history.refresh()
        deliver(2, [message("новое")], 1, "two")
        deliver(3, [message("чужое поколение")], 0, "three", 1)
        compare(history.chat.revision, 1)
        compare(history.get(0).text, "первое")
    }

    /**
     * При смене раздела обновляем счётчик, сохраняя выбор и старую ленту.
     * Возврат должен заново проверить только текущий разговор.
     */
    function test_hiddenHistory() {
        sync.historyVisible = false
        stream.received({id: "a", history: true, revision: 2})
        stream.received({id: "a", activity: true, history: true})
        tryCompare(listReader, "calls", 1)
        listReader.received({rows: [head("a")], summary: {unread: 1}})
        compare(list.summary.unread, 1)
        compare(historyReader.calls, 0)
        sync.historyVisible = true
        tryCompare(historyReader, "calls", 1)
        compare(historyReader.last.chatId, "a")
        deliver(3, [message("новый ответ", "assistant")])
        compare(history.get(0).text, "новый ответ")
    }

    /**
     * Удаление другой карточки должно дойти до владельца черновиков.
     * Выбранная переписка и набранный в ней текст остаются на месте.
     */
    function test_removeBackgroundDraft() {
        drafts.put("a", "текущий", [])
        drafts.put("b", "фоновый", [])
        stream.received({
            id: "b",
            gone: true
        })

        compare(sync.chatId, "a")
        compare(drafts.get("b").text, "")
        compare(drafts.get("a").text, "текущий")

        stream.received({
            id: "a",
            gone: true
        })

        compare(drafts.get("a").text, "")
        compare(sync.chatId, "")
    }

    /**
     * После разрыва сначала сверяем обе выборки. Переход на другую
     * машину снимает отложенный повтор и подписывается заново.
     */
    function test_interruption() {
        stream.received({error: "offline"})
        verify(sync.retry.running)
        sync.active = false
        verify(!sync.retry.running)
        compare(stream.last, null)
        sync.active = true
        stream.received({sync: true})
        tryCompare(historyReader, "calls", 1)
        historyReader.received({error: "offline"})
        verify(sync.repair.running)
        compare(history.get(0).text, "первое")
        compare(history.failure, "")
        sync.port = -2
        verify(!sync.repair.running)
        compare(stream.last.kind, "watch")
        stream.received({id: "a", gone: true})
        compare(history.count, 0)
        compare(history.chat, null)
        compare(sync.chatId, "")
    }

    /**
     * Ответ с шапкой прежнего чата снимает ожидание, сохраняя новую историю пустой.
     * Ответ выбранного чата открывает его историю после запоздавшего пакета.
     */
    function test_switchChat() {
        stream.received({id: "a", history: true})
        verify(sync.messages.running)
        history.reset({kind: "history", chatId: "b"})
        compare(historyReader.last.chatId, "b")
        deliver(5, [message("опоздавшее сообщение")])
        compare(history.loading, false)
        compare(history.chat, null)
        compare(history.count, 0)
        historyReader.received({chat: {id: "b"}, rows: [message("другой чат")]})
        verify(!sync.messages.running)
        compare(historyReader.calls, 1)
        compare(history.chat.id, "b")
        compare(history.get(0).text, "другой чат")
    }

    /**
     * Сервер рассылает изменение и отвечает на PATCH независимо друг от друга.
     * Обе очередности обходятся без повторной загрузки уже показанного ответа.
     */
    function test_readMarkEcho() {
        session.open({id: "a"}, false)
        deliver(4, [message("ответ", "assistant")], 0, "one", 0, true)
        compare(own.last.revision, 4)
        stream.received({id: "a", history: true, revision: 5})
        own.received({chat: {id: "a", revision: 5, unread: false}})
        tryCompare(sync.messages, "running", false)
        compare(historyReader.calls, 1)
        compare(history.chat.revision, 5)
        compare(history.chat.unread, false)

        stream.received({id: "a", history: true, revision: 5})
        verify(!sync.messages.running)
        compare(historyReader.calls, 1)
        stream.received({id: "a", history: true, revision: 6})
        tryCompare(historyReader, "calls", 2)
        deliver(6, [message("новый ответ", "assistant")], 0, "two", 0, true)
        compare(own.last.revision, 6)

        stream.received({id: "a", history: true, revision: 7})
        stream.received({id: "a", history: true, revision: 8})
        own.received({chat: {id: "a", revision: 7, unread: false}})
        tryCompare(historyReader, "calls", 3)
        deliver(8, [message("третий ответ", "assistant")], 0, "three")
        compare(history.get(0).text, "третий ответ")
    }

    /**
     * Пока сервер готовил шапку для ответа на PATCH, появилась новая реплика.
     * Её метку сохраняем до загрузки и показа самой реплики.
     */
    function test_readMarkNewReply() {
        session.open({id: "a"}, false)
        deliver(4, [message("ответ", "assistant")], 0, "one", 0, true)
        stream.received({id: "a", history: true, revision: 6})
        own.received({chat: {id: "a", revision: 6, unread: true}})
        compare(session.selected.unread, true)
        compare(history.chat.revision, 4)
        compare(own.calls, 1)
        tryCompare(historyReader, "calls", 2)
        deliver(6, [message("новый ответ", "assistant")], 0, "two", 0, true)
        compare(own.last.revision, 6)
    }

    /**
     * Принудительная сверка закрывает возможный пропуск событий. Подтверждение
     * прочтения и позднее событие с той же ревизией не должны её отменять.
     */
    function test_readMarkResync() {
        session.open({id: "a"}, false)
        deliver(4, [message("ответ", "assistant")], 0, "one", 0, true)
        stream.received({id: "a", history: true, revision: 5})
        stream.received({sync: true})
        stream.received({id: "a", history: true, revision: 5})
        own.received({chat: {id: "a", revision: 5, unread: false}})
        tryCompare(historyReader, "calls", 2)
        deliver(5, [message("ответ", "assistant")], 0, "one")
        compare(own.calls, 1)
    }

    /**
     * Серия событий о новом ответе в открытом чате ведёт к одной сверке ленты
     * и одной записи прочтения. Сверка во время записи и после неё, а также
     * повторная подписка не дублируют запрос.
     */
    function test_readMarkBurst() {
        session.open({id: "a"}, false)
        compare(historyReader.last.chatId, "a")
        deliver(1, [message("первое"), message("ответ", "assistant")], 0, "one", 0, true)
        compare(own.calls, 1)
        compare(own.last.revision, 1)
        compare(historyReader.calls, 1)
        own.received({chat: {id: "a", revision: 2, unread: false}})
        compare(session.selected.unread, false)

        for (let i = 2; i < 20; ++i) {
            stream.received({id: "a", history: true, revision: i})
        }
        tryCompare(historyReader, "calls", 2)
        deliver(19, [message("первое"), message("ответ", "assistant"), message("новый", "assistant")],
            0, "two", 0, true)
        tryCompare(own, "calls", 2)
        compare(own.last.revision, 19)

        stream.received({id: "a", history: true, revision: 20})
        tryCompare(historyReader, "calls", 3)
        deliver(20, [message("первое"), message("ответ", "assistant"), message("новый", "assistant")],
            0, "two", 0, true)
        compare(own.calls, 2)
        own.received({chat: {id: "a", revision: 21, unread: false}})
        compare(session.selected.unread, false)

        stream.received({sync: true})
        tryCompare(historyReader, "calls", 4)
        deliver(21, [message("первое"), message("ответ", "assistant"), message("новый", "assistant")],
            0, "two", 0, false)
        verify(!history.refreshing && !sync.messages.running)
        compare(own.calls, 2)
        compare(session.selected.revision, 21)
        compare(pen.calls, 0)
    }
    /**
     * Фоновая сверка сохраняет уточнение внутри хода, раскрытие и карточки
     * выданных файлов. Строка не возвращается к отдельному пользовательскому краю.
     */
    function test_clarificationRefresh() {
        history.reset({kind: "history", chatId: "a"})
        history.keepPosition = false
        const answer = message("ответ", "assistant")
        answer.runId = "run"
        answer.sentAt = 40
        answer.startedAt = 1
        answer.actions = [
            {title: "Read", key: "r1", detail: "A.qml", status: "done", at: 10},
            {anchor: "p", at: 20},
            {title: "Edit", key: "e1", detail: "B.qml", status: "done", at: 30}
        ]
        answer.results = [{path: "/run/a.md", label: "a.md", name: "a.md", kind: "markdown"}]
        const explanation = message("пояснение", "assistant")
        explanation.runId = "run"
        explanation.blockId = "p"
        explanation.intermediate = true
        explanation.sentAt = 20
        const clarification = message("уточнение")
        clarification.runId = "run"
        clarification.inTurn = true
        clarification.messageId = "m1"
        clarification.sentAt = 25
        const rows = [explanation, clarification, answer]
        deliver(1, rows)
        compare(history.count, 1)
        compare(history.get(0).progress.count, 4)
        compare(history.get(0).progress.get(2).user, true)
        compare(history.get(0).results.get(0).path, "/run/a.md")
        history.setProperty(0, "opened", true)
        historyReader.calls = 0
        sync.receive({history: true, id: "a", revision: 2})
        tryCompare(historyReader, "calls", 1)
        deliver(2, rows)
        compare(history.get(0).opened, true)
        compare(history.get(0).progress.count, 4)
        compare(history.get(0).progress.get(1).title, "пояснение")
        compare(history.get(0).progress.get(2).title, "уточнение")
        compare(history.get(0).progress.get(2).user, true)
        compare(history.get(0).progress.get(3).detail, "B.qml")
        compare(history.get(0).results.count, 1)
        compare(history.get(0).results.get(0).name, "a.md")
    }

}
