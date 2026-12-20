pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/state" as State

TestCase {
    id: test
    name: "Operations"
    property int replies: 0

    State.Operations { id: jobs }
    Component {
        id: operation
        State.Operation {
            registry: jobs
            running: true
        }
    }
    QtObject {
        id: stub
        property var sent: []
        property int revoked: 0
        signal received(var page)
        function reset() {
            revoked++
        }
        function fetch(request) {
            sent = sent.concat([request])
        }
    }
    State.OperationMonitor {
        id: monitor
        reader: stub
        request: null
        interval: 25
        onReceived: page => {
            test.replies++
            if (page.done) {
                request = null
            }
        }
    }

    /**
     * Временные действия блокируют смену порта даже без кнопки в шапке.
     * Закрытие владельца удаляет только его собственную регистрацию.
     */
    function test_parallel() {
        const first = createTemporaryObject(operation, test, {label: "One"})
        const second = createTemporaryObject(operation, test)
        verify(jobs.busy)
        compare(jobs.active.length, 2)
        compare(jobs.visible.length, 1)
        first.running = false
        verify(jobs.busy)
        compare(jobs.visible.length, 0)
        first.running = true
        second.destroy()
        tryVerify(() => jobs.active.length === 1)
        compare(jobs.active[0], first)
        first.destroy()
        tryCompare(jobs, "busy", false)
    }

    /**
     * Пока нет ответа, таймер не порождает запросы. Отзыв задания защищает
     * следующий модуль от старого ответа на том же канале.
     */
    function test_monitor() {
        monitor.request = {module: "first", id: 1}
        tryVerify(() => stub.sent.length > 0)
        compare(stub.sent[0].kind, "poll")
        wait(80)
        compare(stub.sent.length, 1)
        monitor.request = {module: "second", id: 2}
        compare(stub.revoked, 1)
        stub.received({done: true})
        compare(replies, 0)
        monitor.send("stop")
        compare(stub.sent[1], {module: "second", id: 2, kind: "stop"})
        wait(80)
        compare(stub.sent.length, 2)
        stub.received({done: false})
        tryVerify(() => stub.sent.length >= 3)
        compare(stub.sent[2].kind, "poll")
        stub.received({done: true})
        wait(80)
        compare(stub.sent.length, 3)
        compare(replies, 2)
    }
}
