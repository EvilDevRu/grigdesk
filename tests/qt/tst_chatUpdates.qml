import QtQuick
import QtTest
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

    Reader { id: stream }
    Reader { id: listReader }
    Reader { id: historyReader }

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
        onRemoved: history.reset({})
    }

    function head(id) {
        return {
            id, title: id, previewSource: "превью", updatedAt: 1,
            pinned: false, unread: false, hasDraft: false
        }
    }

    function message(text, role = "user") {
        return {
            role, text, files: [], actions: [], changed: "", runId: "",
            provider: "", modelName: "", actualModel: "", sentAt: 1, stopped: false
        }
    }

    /**
     * Курсор снабжён границей до группировки, как в выдаче Go.
     * Порции намеренно маленькие, чтобы проверить стык нескольких запросов.
     */
    function deliver(revision, rows, offset = 0, hash = "", epoch = 0) {
        historyReader.received({
            chat: {id: "a", revision},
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
        list.reset({kind: "list", filter: "unread", project: "x", search: "пример"})
        listReader.received({rows: [head("a"), head("b")], cursor: ""})
        history.reset({kind: "history", chatId: "a"})
        deliver(1, [message("первое")], 0, "one")
        listReader.calls = 0
        historyReader.calls = 0
    }

    function cleanup() {
        sync.active = false
        history.reset({})
        list.reset({})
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
        history.reset({kind: "history", chatId: "b"})
        compare(historyReader.last.chatId, "b")
        deliver(5, [message("опоздавшее сообщение")])
        compare(history.loading, false)
        compare(history.chat, null)
        compare(history.count, 0)
        historyReader.received({chat: {id: "b"}, rows: [message("другой чат")]})
        wait(250)
        compare(historyReader.calls, 1)
        compare(history.chat.id, "b")
        compare(history.get(0).text, "другой чат")
    }
}
