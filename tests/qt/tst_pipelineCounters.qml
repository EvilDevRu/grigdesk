pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/shell" as Shell
import "../../client/ui/state" as State
import "../../client/ui/theme"

Item {
    width: 900
    height: 100

    component Channel: QtObject {
        property string kind: ""
        property int count: 0
        signal received(var reply)

        function reset() {
            kind = ""
        }

        function fetch(request) {
            kind = request.kind
            count++
        }
    }

    Channel { id: reader }
    Channel { id: watcher }
    QtObject {
        id: feed
        property var queue: null
        property int reads: 0
        signal listed()

        function refresh() {
            reads++
        }
    }
    State.TaskRuns {
        id: runs
        reader: reader
        watcher: watcher
        active: false
        port: 1
        bySource: false
        pipeline: null
    }
    Shell.PipelineStrip {
        id: strip
        room: 900
        group: ""
        counts: runs.counts
        labels: ({
            pipeline: "Конвейер",
            pipeWaiting: "Ждут вас",
            pipeStops: "Остановлены",
            pipeFinished: "Завершены",
            pipeNoInfo: "Нет данных",
            working: "В работе"
        })
    }
    SignalSpy {
        id: opened
        target: strip
        signalName: "openRequested"
    }

    TestCase {
        name: "PipelineCounters"
        when: windowShown

        readonly property var counts: ({
            running: 12,
            waiting: 0,
            stopped: 4,
            finished: 12345
        })

        // В каждом сценарии окно начинает с одного снимка очереди
        // и одной подписки на события выбранного компьютера.
        function init() {
            failOnWarning(/.*/)
            runs.active = true
            compare(watcher.kind, "watch")
            compare(reader.kind, "counts")
        }

        // Ни значения другой машины, ни ответ отменённого чтения
        // не должны влиять на начальное состояние следующего сценария.
        function cleanup() {
            Skin.touch = Qt.platform.os === "android"
            opened.clear()
            runs.active = false
            runs.bySource = false
            runs.pipeline = null
            runs.port = 1
            strip.room = 900
            compare(runs.counts, null)
            compare(watcher.kind, "")
            compare(reader.kind, "")
        }

        // При открытой очереди только страница запрашивает список, при
        // открытой доске все четыре счётчика приходят с отметками задач.
        function test_singleSubscription() {
            const subscriptions = watcher.count
            reader.received({counts})
            runs.bySource = true
            compare(reader.kind, "activity")
            reader.received({
                counts,
                activity: {"a:1": {group: "running"}}
            })
            compare(runs.byTask["a:1"].group, "running")
            compare(runs.counts.finished, 12345)
            runs.pipeline = feed
            runs.bySource = false
            compare(reader.kind, "")
            compare(runs.byTask, {})
            compare(watcher.count, subscriptions)

            const previous = reader.count
            watcher.received({})
            compare(feed.reads, 1)
            compare(reader.count, previous)
            const updated = Object.assign({}, counts, {waiting: 3})
            feed.queue = {reply: {counts: updated}}
            feed.listed()
            compare(runs.counts.waiting, 3)
            feed.queue.error = "offline"
            feed.listed()
            compare(runs.counts, null)
            runs.pipeline = null
            compare(reader.kind, "counts")
        }

        // Замена подключения отзывает и ожидание события, и снимок.
        // В деморежиме остаётся локальное чтение без подписки.
        function test_connection() {
            reader.received({counts})
            const subscriptions = watcher.count
            const reads = reader.count
            runs.port = 2
            compare(runs.counts, null)
            compare(watcher.count, subscriptions + 1)
            compare(reader.count, reads + 1)
            reader.received({counts})
            watcher.received({})
            compare(reader.count, reads + 2)
            reader.received({error: "invalid"})
            compare(runs.counts, null)
            runs.active = false
            reader.received({counts})
            compare(runs.counts, null)
            runs.port = 0
            runs.active = true
            compare(reader.kind, "counts")
            compare(watcher.kind, "")
        }

        // Если чтение дольше интервала между событиями, первый ответ всё равно
        // попадает в шапку. Вслед за ним нужен ровно один повторный снимок.
        function test_slowQueue() {
            const reads = reader.count
            watcher.received({})
            watcher.received({})
            compare(reader.count, reads)
            reader.received({counts})
            compare(runs.counts.running, 12)
            compare(reader.count, reads + 1)

            const updated = Object.assign({}, counts, {running: 11})
            reader.received({counts: updated})
            compare(runs.counts.running, 11)
            compare(reader.count, reads + 1)
            watcher.received({})
            watcher.received({})
            runs.bySource = true
            compare(reader.kind, "activity")
            reader.received({counts})
            compare(reader.count, reads + 3)
        }

        // На сенсорном экране у каждой группы остаётся полная область нажатия
        // даже в режиме с числом под значком и без отдельной кнопки очереди.
        function test_touch() {
            Skin.touch = true
            reader.received({counts})
            strip.room = strip.stackedWidth
            tryCompare(strip, "width", strip.room)
            for (const group of strip.groups) {
                const button = findChild(strip, "pipeline-count-" + group)
                verify(button.width >= Skin.sizes.button)
                verify(button.height >= Skin.sizes.button)
                mouseClick(button)
            }
            compare(opened.signalArguments.map(args => args[0]), strip.groups)
        }

        // Перевод доступен в подсказке и экранному диктору. Длинное имя
        // не расширяет кнопку и не сдвигает соседние счётчики.
        function test_groupName() {
            reader.received({counts})
            const labels = strip.labels
            const waiting = findChild(strip, "pipeline-count-waiting")
            const width = strip.rowWidth
            const title = "Awaiting your decision"

            strip.labels = Object.assign({}, labels, {pipeWaiting: title})
            verify(waiting.Accessible.name.includes(title))
            verify(waiting.description.includes(title))
            compare(strip.rowWidth, width)
            tryCompare(strip, "width", width)
            strip.labels = labels
        }

        function test_counterRefresh_data() {
            return [
                {
                    tag: "row",
                    stacked: false
                },
                {
                    tag: "stacked",
                    stacked: true
                }
            ]
        }

        // Запас на три цифры сохраняет раскладку при обновлении. В строке
        // расширяется кнопка изменившегося числа, в столбце сохраняется ширина.
        function test_counterRefresh(data) {
            const buttons = strip.groups.map(group => findChild(strip, "pipeline-count-" + group))
            const positions = () => buttons.map(button => button.mapToItem(strip, 0, 0).x)
            const pairs = buttons.map(button => findChild(button, "pipelinePair"))
            strip.room = data.stacked ? strip.stackedWidth : strip.reservedWidth
            tryCompare(strip, "width", data.stacked ? strip.stackedWidth : strip.rowWidth)
            verify(waitForPolish(strip.Window.window))
            const start = positions()
            const byLength = {}

            for (const value of [0, 9, 10, 99, 100, 999, 1]) {
                if (!runs.reading) {
                    watcher.received({})
                }
                reader.received({counts: {
                    waiting: value,
                    running: 0,
                    stopped: 12,
                    finished: 123
                }})
                verify(waitForPolish(strip.Window.window))
                compare(strip.stacked, data.stacked)
                verify(buttons.every(button => button.visible))
                compare(buttons[1].value, String(value))
                if (data.stacked) {
                    compare(strip.width, strip.room)
                    compare(positions(), start)
                    continue
                }

                compare(strip.reservedWidth, strip.room)
                compare(strip.width, strip.rowWidth)
                verify(strip.width <= strip.room)
                const length = String(value).length
                if (byLength[length]) {
                    compare(positions(), byLength[length])
                }
                byLength[length] = positions()

                for (let i = 1; i < pairs.length; ++i) {
                    const previous = pairs[i - 1]
                    const end = previous.mapToItem(strip, previous.width, 0).x
                    compare(pairs[i].mapToItem(strip, 0, 0).x - end, Skin.space.row)
                }
            }
        }

        // На каждом пороге либо помещается вся группа, либо остаётся
        // одна кнопка с доступным именем, включая нули и длинные числа.
        function test_width() {
            const waiting = findChild(strip, "pipeline-count-waiting")
            const all = findChild(strip, "pipeline-open")
            compare(waiting.value, "—")
            reader.received({counts})
            compare(waiting.value, "0")
            verify(all.Accessible.name.includes("Ждут вас · 0"))
            verify(all.Accessible.name.includes("Завершены · 12345"))
            verify(waiting.Accessible.name.includes("Ждут вас · 0"))
            tryCompare(strip, "width", strip.rowWidth)
            verify(strip.width <= 7 * Skin.sizes.button)
            strip.room = strip.reservedWidth
            verify(!strip.stacked)
            verify(waiting.visible)
            tryCompare(strip, "width", strip.rowWidth)
            strip.room--
            verify(strip.stacked)
            strip.room = strip.stackedWidth + Skin.sizes.button
            verify(strip.stacked)
            verify(waiting.visible && all.visible)
            tryCompare(strip, "width", strip.room)
            strip.room = strip.stackedWidth
            verify(waiting.visible && !all.visible)
            tryCompare(strip, "width", strip.room)
            strip.room--
            verify(!waiting.visible && all.visible)
            strip.room = Skin.sizes.button
            verify(!waiting.visible)
            verify(all.visible)
            tryCompare(strip, "width", strip.room)
            strip.room--
            verify(!strip.visible)
        }
    }
}
