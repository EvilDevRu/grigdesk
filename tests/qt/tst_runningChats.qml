import QtQuick
import QtTest
import "../../client/ui/modules/chats" as Chats
import "../../client/ui/state" as State

/**
 * Модель работающих чатов: серверный фильтр, пагинация, дедупликация,
 * резерв локальных ходов для старого сервера, смена подключения и ошибки.
 */
TestCase {
    id: test
    name: "RunningChats"

    component Reader: QtObject {
        property var requests: []
        property int calls: 0
        property int resets: 0
        signal received(var page)

        function fetch(request) {
            requests.push(request)
            calls++
        }

        function reset() {
            resets++
        }
    }

    Reader { id: reader }

    Chats.RunningChats {
        id: running
        reader: reader
        port: 0
        local: []
    }

    State.Operations { id: jobs }
    // То же условие, что в ChatPage: смена подключения закрыта только своими ходами.
    State.Operation {
        registry: jobs
        running: running.local.length > 0
    }

    function head(id) {
        return {id}
    }

    function page(rows, cursor = "", archived = 0, protocol = true) {
        return {rows, cursor, filtersProtocol: protocol, summary: {active: 99, archived}}
    }

    function batch(count, from = 0) {
        const rows = []
        for (let i = 0; i < count; ++i) {
            rows.push(head("c" + (from + i)))
        }
        return rows
    }

    function ids() {
        return Array.from(running.ids).sort()
    }

    function init() {
        failOnWarning(/.*/)
        running.local = []
        reader.requests = []
        reader.calls = 0
        reader.resets = 0
        running.machine = 0
        running.port = 8140
        compare(reader.calls, 1)
        compare(reader.requests[0], {
            module: "chats", kind: "list", filter: "working", archived: false,
            search: "", project: "", cursor: ""
        })
    }

    function cleanup() {
        running.port = 0
    }

    /** Нет активных чатов: пустой снимок подтверждает ноль. */
    function test_empty() {
        verify(!!running.sequence)
        reader.received(page([]))
        compare(running.ids.size, 0)
    }

    /** Повторный снимок добавляет новые чаты и сохраняет активные. */
    function test_several() {
        reader.received(page([head("a")]))
        compare(ids(), ["a"])
        running.refresh()
        tryCompare(reader, "calls", 2)
        reader.received(page([head("b"), head("c"), head("a")]))
        compare(ids(), ["a", "b", "c"])
        verify(!jobs.busy)
    }

    /** Несколько запусков одного чата на разных страницах считаются один раз. */
    function test_sameChatTwice() {
        reader.received(page([head("a"), head("b")], "c2"))
        compare(reader.requests[1].cursor, "c2")
        reader.received(page([head("b"), head("a")]))
        compare(ids(), ["a", "b"])
        compare(running.ids.size, 2)
    }

    /**
     * Чужие запуски: другое окно, телефон, до открытия Qt, сжатие контекста
     * и фоновая работа видны только через серверный снимок. Ожидающий очередь
     * чат без активного запуска в снимок не попадает.
     */
    function test_foreign() {
        reader.received(page([head("phone"), head("before-open"), head("compact"), head("background")]))
        compare(running.ids.size, 4)
        compare(ids(), ["background", "before-open", "compact", "phone"])
        verify(!jobs.busy)
        running.refresh()
        tryCompare(reader, "calls", 2)
        reader.received(page([head("phone")]))
        compare(ids(), ["phone"])
        running.refresh()
        tryCompare(reader, "calls", 3)
        reader.received(page([]))
        compare(running.ids.size, 0)
    }

    /** Свой ход виден сразу после подтверждения приёма, до ответа сервера. */
    function test_localTurn() {
        running.local = ["mine"]
        compare(ids(), ["mine"])
        verify(jobs.busy)
        reader.received(page([head("other"), head("mine")]))
        compare(ids(), ["mine", "other"])
        running.local = []
        running.refresh()
        tryCompare(reader, "calls", 2)
        reader.received(page([head("other")]))
        compare(ids(), ["other"])
        verify(!jobs.busy)
    }

    /**
     * Более сорока работающих чатов дочитываются страницами. Согласованный
     * результат заменяет прежний список целиком: промежуточного нуля нет.
     */
    function test_pagination() {
        reader.received(page(batch(40), "c2"))
        verify(!!running.sequence)
        compare(running.ids.size, 0)
        reader.received(page(batch(40, 40), "c3"))
        compare(running.ids.size, 0)
        reader.received(page(batch(5, 80)))
        compare(running.ids.size, 85)
        verify(running.ids.has("c84"))
        compare(reader.calls, 3)
        running.refresh()
        tryCompare(reader, "calls", 4)
        reader.received(page(batch(40), "c2"))
        compare(running.ids.size, 85)
        reader.received(page(batch(46, 40)))
        compare(running.ids.size, 86)
    }

    /** Работающие архивные чаты читаются тем же фильтром после активных. */
    function test_archived() {
        reader.received(page([head("a")], "", 2))
        compare(reader.requests.length, 2)
        verify(reader.requests[1].archived)
        reader.received(page([head("z"), head("a")]))
        compare(ids(), ["a", "z"])
    }

    /** Повторяющийся курсор не превращается в бесконечный цикл. */
    function test_cursorLoop() {
        reader.received(page([head("a")], "c2"))
        reader.received(page([head("a")], "c2"))
        compare(reader.requests.length, 2)
        compare(running.ids.size, 1)
    }

    /** Новый снимок заменяет старый, завершённые чаты исчезают. */
    function test_replacement() {
        reader.received(page([head("a"), head("b"), head("c")]))
        running.refresh()
        tryCompare(reader, "calls", 2)
        reader.received(page([head("d"), head("c"), head("b")]))
        compare(ids(), ["b", "c", "d"])
    }

    /** Серии событий во время чтения дают одну догоняющую сверку. */
    function test_burst() {
        running.refresh()
        running.refresh()
        verify(running.queued)
        compare(reader.requests.length, 1)
        reader.received(page([head("a")]))
        tryCompare(reader, "calls", 2)
        verify(!running.delay.running)
        compare(reader.requests.length, 2)
        reader.received(page([head("a")]))
        verify(!running.queued && !running.sequence)
    }

    /** Старый сервер без фильтров: остаётся только подтверждённый свой ход. */
    function test_unsupported() {
        running.local = ["mine"]
        reader.received(page([head("a"), head("b")], "", 0, false))
        verify(!running.supported)
        compare(ids(), ["mine"])
        running.refresh()
        verify(!running.delay.running && !running.sequence)
        compare(reader.requests.length, 1)
        running.port = 8141
        compare(reader.requests.length, 2)
        verify(running.supported)
        compare(ids(), ["mine"])
    }

    /** Смена машины очищает список сразу, поздний ответ прежнего подключения отбрасывается. */
    function test_switchMachine() {
        reader.received(page([head("old")]))
        compare(running.ids.size, 1)
        running.port = 0
        compare(ids(), ["old"])
        reader.received(page([head("late")]))
        compare(running.ids.size, 1)
        running.port = 8141
        compare(running.ids.size, 0)
        verify(reader.resets >= 2)
        reader.received(page([head("new")]))
        compare(ids(), ["new"])
    }

    /** При временной ошибке сохраняется последний снимок и планируется повтор. */
    function test_transientError() {
        reader.received(page([head("a")]))
        running.refresh()
        tryCompare(reader, "calls", 2)
        reader.received({error: "offline"})
        compare(ids(), ["a"])
        verify(running.repair.running)
        running.load()
        tryCompare(reader, "calls", 3)
        reader.received(page([head("a"), head("b")]))
        verify(!running.repair.running)
        compare(ids(), ["a", "b"])
    }

    /** Восстановление подписки сохраняет прежний снимок до ответа сервера. */
    function test_reconnect() {
        reader.received(page([head("a")]))
        running.port = 0
        running.port = 8140
        compare(reader.requests.length, 2)
        compare(ids(), ["a"])
        reader.received(page([head("b")]))
        compare(ids(), ["b"])
    }
}
