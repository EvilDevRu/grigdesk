import QtQuick
import QtTest
import "../../client/ui/modules/chats" as Chats

TestCase {
    id: test
    name: "ChatSelection"
    when: windowShown
    readonly property alias chatSelection: selection

    Item {
        id: trigger
        width: 720
        height: 480

        Chats.ChatListMenu {
            id: menu
            archived: false
            selection: test.chatSelection
        }
    }

    QtObject {
        id: desk
        property bool connected: true
        property string chatId: "other"
        property var runningIds: new Set()
        property var session: QtObject {
            property bool busy: false
            property bool working: false
            property QtObject history: QtObject {
                function refresh() {
                    ++test.historyReads
                }
            }
        }
        property var labels: new Proxy({}, {get: (_, key) => key + " {count}"})
        property var catalog: ({ chatLabel: row => row.title })
        property var events: test

        function backToList() {
            chatId = ""
        }

        function projectTitle(id) {
            return ""
        }
    }

    property string failure: ""
    property var deleted: []
    property int historyReads: 0

    function problem(reason, saved) {
        failure = reason
    }

    QtObject {
        id: channel
        signal received(var page)
        signal invalidated()
        property var calls: []

        function fetch(request) {
            calls = calls.concat([request])
        }
    }

    Chats.Pages {
        id: pages
        reader: QtObject {
            property int reads: 0
            signal received(var page)
            function fetch(request) {
                ++reads
            }
            function reset() {}
        }
    }
    Chats.ChatSelection {
        id: selection
        desk: desk
        pages: pages
        writer: channel
        onRemoved: id => test.deleted = test.deleted.concat([id])
    }

    function head(id) {
        return {
            id: id,
            title: "Заголовок " + id,
            project: "",
            modelName: "",
            updatedAt: 123,
            pinned: id === "a",
            previewSource: "",
            unread: id !== "a",
            revision: 42,
            hasDraft: false
        }
    }

    /**
     * Запуск каждого сценария получает собственный набор карточек.
     * Порт не открывается, подтверждения передаются вручную.
     */
    function init() {
        channel.invalidated()
        channel.calls = []
        failure = ""
        deleted = []
        desk.connected = true
        desk.runningIds = new Set()
        desk.session.busy = false
        desk.chatId = "other"
        historyReads = 0
        pages.reset({kind: "list"})
        pages.reader.received({rows: ["a", "b", "c"].map(head), cursor: "more"})
    }

    /**
     * Пока открыт вопрос об удалении, сессия может заняться другой записью.
     * Подтверждение сохраняет выбор и сообщает причину отказа.
     */
    function test_busyAtConfirmation() {
        selection.selectLoaded()
        desk.session.busy = true
        selection.apply(selection.snapshot(selection.ids), "delete", false, true)
        compare(channel.calls, [])
        compare(failure, "settingsBusy")
        compare([...selection.ids], ["a", "b", "c"])
    }

    /**
     * При восстановлении открытого чата сверяются карточка и переписка.
     * Ключ открытого чата остаётся прежним.
     */
    function test_restoreOpenChat() {
        desk.chatId = "a"
        const reads = pages.reader.reads
        selection.apply(selection.snapshot(new Set(["a"])), "archive", false, false)
        channel.received({chat: head("a")})
        compare(desk.chatId, "a")
        compare(historyReads, 1)
        compare(pages.reader.reads, reads + 1)
    }

    /**
     * Пункты группы доступны при одном работающем чате. Счётчик и серия
     * учитывают только свободные строки, занятая сохраняет отметку.
     */
    function test_groupWithRunningChat() {
        selection.selectLoaded()
        desk.runningIds = new Set(["b"])
        menu.show(trigger, Qt.point(10, 10))
        tryCompare(menu, "opened", true)
        const archive = findChild(menu.contentItem, "chat-menu-archive")
        const remove = findChild(menu.contentItem, "chat-menu-delete")
        compare(archive.enabled, true)
        compare(remove.enabled, true)
        compare(archive.affected, 2)
        compare(remove.affected, 2)
        menu.execute("archive", true)
        channel.received({chat: head("a")})
        channel.received({chat: head("c")})
        compare(channel.calls.map(job => job.chatId), ["a", "c"])
        compare([...selection.ids], ["b"])
    }

    function cleanup() {
        menu.dismiss()
    }

    /**
     * У занятого чата удаление и архив недоступны. При обходе вверх
     * с первой команды фокус попадает на выбор чата, минуя эти пункты.
     */
    function test_menuKeyboard() {
        desk.runningIds = new Set(["a"])
        menu.show(trigger, Qt.point(10, 10), "a", true)
        tryCompare(menu, "opened", true)
        const unpin = findChild(menu.contentItem, "chat-menu-unpin")
        const select = findChild(menu.contentItem, "chat-menu-select")
        tryCompare(unpin, "activeFocus", true)
        keyClick(Qt.Key_Up)
        tryCompare(select, "activeFocus", true)
        keyClick(Qt.Key_Down)
        tryCompare(unpin, "activeFocus", true)
        keyClick(Qt.Key_Up)
        keyClick(Qt.Key_Return)
        tryCompare(menu, "visible", false)
        compare([...selection.ids], ["a"])
        compare(channel.calls, [])
    }

    /**
     * Перестановка меняет индексы, догрузка не расширяет прежний выбор.
     * Исчезнувшая строка и смена области снимают соответствующие отметки.
     */
    function test_scope() {
        selection.toggle("b")
        pages.replaceList(["b", "c", "a"].map(head))
        pages.loaded(false, true)
        selection.toggle("c", true)
        compare(selection.count, 2)
        verify(selection.ids.has("b"))
        verify(!selection.ids.has("a"))
        selection.selectLoaded()
        pages.fetch(true)
        pages.reader.received({rows: [head("d")]})
        compare(selection.count, 3)
        verify(!selection.ids.has("d"))
        pages.replaceList(["a", "c", "d"].map(head))
        pages.loaded(false, true)
        compare(selection.count, 2)
        pages.reset({kind: "list", search: "a"})
        compare(selection.count, 0)
    }

    /**
     * Ревизия принадлежит показанной строке. Ошибка одной записи сохраняет
     * соответствующую отметку, остальные запросы идут по очереди.
     */
    function test_partial() {
        selection.selectLoaded()
        selection.apply(selection.snapshot(selection.ids), "unread", false, true)
        verify(selection.busy)
        compare(channel.calls.length, 1)
        compare(channel.calls[0].chatId, "b")
        compare(channel.calls[0].revision, 42)
        pages.replaceList(["d", "c", "b"].map(head))
        pages.loaded(false, true)
        channel.received({error: "expired"})
        compare(channel.calls.length, 2)
        compare(channel.calls[1].chatId, "c")
        channel.received({chat: head("c")})
        verify(!selection.busy)
        compare(failure, "expired")
        compare(selection.count, 1)
        verify(selection.ids.has("b"))
    }

    /**
     * После подтверждения группа остаётся прежней. Запущенный тем временем
     * ход защищён и не мешает обработке следующего свободного чата.
     */
    function test_running() {
        selection.selectLoaded()
        const snapshot = selection.snapshot(selection.ids)
        selection.apply(snapshot, "delete", false, true)
        selection.apply(snapshot, "delete", false, true)
        compare(channel.calls.length, 1)
        desk.runningIds = new Set(["b"])
        channel.received({chatId: "a"})
        compare(channel.calls[1].chatId, "c")
        channel.received({chatId: "c"})
        compare(deleted, ["a", "c"])
        compare(selection.count, 1)
        verify(selection.ids.has("b"))
        compare(failure, "chatListBusy")
    }

    // Уведомление о новом ходе опережает снимок работающих чатов.
    // Пропускаем запись в этой группе, следующая попытка сверяется заново.
    function test_turnDuringArchive() {
        selection.selectLoaded()
        selection.apply(selection.snapshot(selection.ids), "archive", true, true)
        selection.markBusy("b")
        channel.received({chat: head("a")})
        compare(channel.calls.map(job => job.chatId), ["a", "c"])
        channel.received({chat: head("c")})
        compare(selection.count, 1)
        verify(selection.ids.has("b"))
        compare(failure, "chatListBusy")
        selection.apply(selection.snapshot(selection.ids), "archive", true, true)
        compare(channel.calls[2].chatId, "b")
        channel.received({chat: head("b")})
        compare(selection.count, 0)
    }

    // В другом окне ход начался раньше обновления working=1. Только сервер
    // знает о занятости, остальные чаты архивируются в том же порядке.
    function test_busyArchive() {
        selection.selectLoaded()
        selection.apply(selection.snapshot(selection.ids), "archive", true, true)
        channel.received({chat: head("a")})
        channel.received({error: "chatListBusy"})
        compare(channel.calls.map(job => job.chatId), ["a", "b", "c"])
        channel.received({chat: head("c")})
        compare(selection.count, 1)
        verify(selection.ids.has("b"))
        compare(failure, "chatListBusy")
    }

    /**
     * Стоп не обрывает уже отправленный DELETE. Подтверждённый чат уходит
     * из выбора, остальные можно проверить перед следующей операцией.
     */
    function test_stop() {
        selection.selectLoaded()
        selection.apply(selection.snapshot(selection.ids), "delete", false, true)
        selection.stopping = true
        verify(selection.busy)
        channel.received({chatId: "a"})
        compare(channel.calls.length, 1)
        compare(deleted, ["a"])
        verify(!selection.busy)
        compare(selection.count, 2)
        verify(!selection.ids.has("a"))
        compare(failure, "")
    }

    /**
     * Нет подтверждения удаления — не очищаем черновик. При смене подключения
     * запоздавший ответ не должен запустить запись на следующей машине.
     */
    function test_unconfirmed() {
        selection.selectLoaded()
        const snapshot = selection.snapshot(selection.ids)
        selection.apply(snapshot, "delete", false, true)
        channel.received({chatId: "a"})
        channel.received({error: "offline"})
        compare(channel.calls.length, 2)
        compare(deleted, ["a"])
        compare(failure, "offline")
        compare(selection.count, 2)
        selection.apply(selection.snapshot(selection.ids), "delete", false, true)
        channel.invalidated()
        channel.received({chatId: "b"})
        compare(deleted, ["a"])
        compare(channel.calls.length, 3)
        verify(!selection.busy)
        compare(selection.count, 0)
    }
}
