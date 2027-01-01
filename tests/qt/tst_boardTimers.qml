pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/state" as State
import "../../client/ui/services"
import "../../client/ui/modules/board" as Board
import "../../client/ui/shell" as Shell
import "../../client/ui/theme"

Item {
    id: screen
    width: 480
    height: 80

    component Channel: QtObject {
        property var last: null
        property int requests: 0
        signal received(var page)

        function fetch(query) {
            last = query
            requests++
        }

        function reset() {
            last = null
        }
    }

    Channel { id: reader }
    Channel { id: writes }
    Channel { id: watcher }
    State.Operations { id: jobs }
    Board.BoardWriter {
        id: writer
        registry: jobs
        reader: writes
    }
    Board.BoardTimers {
        id: timers
        reader: reader
        watcher: watcher
        writer: writer
        board: null
        port: 1
        active: false
    }
    Shell.TimerStrip {
        id: strip
        timers: timers
        room: screen.width
        labels: new Proxy({
            boardTimersOne: "{count} таймер",
            boardTimersFew: "{count} таймера",
            boardTimersMany: "{count} таймеров"
        }, {get: (values, key) => values[key] || String(key)})
    }

    TestCase {
        name: "BoardTimers"
        when: windowShown
        readonly property var live: ({
            id: "12345678901234567890",
            driver: "alpha",
            source: "alpha@a",
            generation: 0,
            name: "Alpha",
            title: "Задача",
            started: 100,
            elapsed: 900
        })

        // Для каждого сценария запросы отправляются вручную. Заодно проверяем,
        // что возвращение в окно не требует нового события от сервера.
        function init() {
            failOnWarning(/.*/)
            strip.room = screen.width
            timers.port = 1
            timers.clear()
            writes.requests = 0
            reader.requests = 0
            timers.active = true
            compare(reader.last.kind, "timers")
            compare(watcher.last.kind, "watch")
        }

        function cleanup() {
            timers.active = false
            timers.undo.interval = 6000
            if (writer.running) {
                writes.received({error: "rejected"})
            }
        }

        // Если число целиком не помещается, оставляем только часы.
        // Доступное имя сохраняет количество и форму слова в обоих режимах.
        function test_compactCount() {
            const open = findChild(strip, "timer-open")
            const counter = findChild(strip, "timer-count")
            reader.received({rows: Array.from({length: 21}, (_, i) => ({id: String(i + 1)}))})
            tryCompare(counter, "visible", true)
            compare(counter.text, "21")
            tryVerify(() => counter.width >= counter.implicitWidth)
            verify(open.Accessible.name.startsWith("21 таймер ·"))
            strip.room = Skin.sizes.button
            tryCompare(counter, "visible", false)
            verify(open.visible)
            verify(open.Accessible.name.startsWith("21 таймер ·"))
            strip.room = screen.width
            tryCompare(counter, "visible", true)
            verify(!counter.truncated)
        }

        // Соседние кнопки шапки сохраняют место при смене разряда.
        // Если до края окна осталось меньше места, число всё ещё видно целиком.
        function test_counterRefresh() {
            const counter = findChild(strip, "timer-count")
            const rows = n => Array.from({length: n}, (_, i) => ({id: String(i + 1)}))
            reader.received({rows: rows(2)})
            tryVerify(() => counter.visible && strip.width > 0)
            verify(waitForPolish(strip.Window.window))
            const initial = strip.width

            for (const count of [10, 101, 9]) {
                watcher.received({})
                reader.received({rows: rows(count)})
                verify(waitForPolish(strip.Window.window))
                compare(counter.text, String(count))
                compare(strip.width, initial)
                verify(counter.visible && !counter.truncated)
            }
            strip.room = strip.countWidth + 2 * Skin.space.xs
            verify(waitForPolish(strip.Window.window))
            verify(counter.visible && !counter.truncated)
            verify(strip.width < initial)
        }

        // Запущенный ранее фоновый ответ не отменяет принятую паузу.
        // Отложенное действие исчезает без запроса и без второго POST.
        function test_timeout() {
            reader.received({rows: [live]})
            watcher.received({})
            verify(timers.reading)
            verify(timers.toggle())
            compare(reader.last, null)
            reader.received({rows: []})
            compare(timers.single.id, live.id)
            timers.undo.interval = 20
            writes.received({changed: true})
            reader.received({rows: []})
            verify(timers.paused)
            tryCompare(timers, "task", null)
            verify(!timers.toggle())
            compare(writes.requests, 1)
        }

        // Ответ после паузы должен изменить только индикацию окна. Новая
        // команда использует исходный адрес и никогда не отправляет подпись.
        function test_pauseResume() {
            reader.received({rows: [live]})
            const action = findChild(strip, "timer-toggle")
            const runningWidth = strip.width
            verify(action.Accessible.name.includes(live.id))
            verify(timers.writable)
            verify(timers.toggle())
            verify(!timers.toggle())
            verify(timers.pending)
            compare(strip.width, runningWidth)
            verify(!action.enabled)
            verify(action.Accessible.name.startsWith(strip.labels.boardPausing))
            verify(!timers.paused)
            verify(jobs.busy)
            compare(writes.last, {
                module: "board",
                kind: "pause",
                id: live.id,
                source: live.source,
                driver: live.driver,
                generation: 0
            })

            writes.received({changed: true})
            verify(!jobs.busy)
            compare(timers.paused.id, live.id)
            compare(action.symbol, "play")
            verify(action.Accessible.name.startsWith(strip.labels.boardResume))
            compare(reader.last.background, false)
            reader.received({rows: []})
            verify(timers.toggle())
            compare(writes.last.kind, "start")
            compare(writes.last.source, live.source)
            verify(!timers.undo.running)
            verify(timers.pending)
            writes.received({changed: true})
            reader.received({rows: [live]})
            verify(!timers.paused)
            compare(timers.single.id, live.id)
            compare(writes.requests, 2)
        }

        // Пустой ответ, неполное чтение и два совпадающих номера у разных
        // владельцев не дают права выбрать первую задачу для быстрой команды.
        function test_incompleteAndMany() {
            reader.received({rows: []})
            verify(!timers.task)
            verify(!timers.incomplete)
            compare(strip.width, 0)
            watcher.received({})
            reader.received({rows: [live], unavailable: ["beta"]})
            verify(timers.incomplete)
            compare(timers.rows.length, 1)
            const counter = findChild(strip, "timer-count")
            tryCompare(counter, "visible", true)
            compare(counter.text, strip.labels.boardCheckTimers)
            verify(!findChild(strip, "timer-toggle").visible)
            verify(!timers.toggle())
            watcher.received({})
            reader.received({rows: [live, Object.assign({}, live, {driver: "beta", source: "beta@b"})]})
            compare(timers.rows.length, 2)
            verify(!timers.toggle())
            watcher.received({})
            reader.received({error: "offline"})
            verify(timers.incomplete)
            verify(!timers.toggle())
            compare(writes.requests, 0)
        }

        // Потеря ответа приводит к повторному чтению, команда остаётся
        // единственной. До сверки нельзя снова нажать на старую паузу.
        function test_uncertain() {
            reader.received({rows: [live]})
            verify(timers.toggle())
            writes.received({error: "boardUnconfirmed"})
            verify(!timers.paused)
            verify(!timers.toggle())
            compare(reader.last.background, false)
            reader.received({rows: []})
            verify(!timers.task)
            compare(writes.requests, 1)
        }

        // Смена подключения и новое поколение отзывают продолжение. При
        // сворачивании окна отменяются оба фоновых запроса, включая ожидание SSE.
        function test_reconnect() {
            reader.received({rows: [live]})
            verify(timers.toggle())
            writes.received({changed: true})
            verify(timers.paused)
            watcher.received({changed: true})
            verify(!timers.task)
            reader.received({rows: [live]})
            timers.port++
            verify(!timers.task)
            verify(!timers.toggle())
            timers.active = false
            compare(watcher.last, null)
            compare(reader.last, null)
            reader.received({rows: [live]})
            verify(!timers.task)
            timers.active = true
            reader.received({error: "expired"})
            verify(!timers.task)
            verify(!timers.incomplete)
        }

        // Без метки старта остаётся время поставщика. При её наличии секунды
        // считаем локально, не добавляя время ранее завершённых сессий.
        function test_duration() {
            compare(Format.elapsed(live, 101900), "00:00:01")
            compare(Format.elapsed(live, 99999), "00:00:00")
            compare(Format.elapsed(live, 90100000), "25:00:00")
            compare(Format.elapsed({elapsed: 61}, 0), "00:01:01")
            compare(Format.elapsed({started: 1, elapsed: 2, running: false}, 86000), "00:00:02")
        }
    }
}
