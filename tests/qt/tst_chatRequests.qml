import QtQuick
import QtTest
import "../../client/ui/modules/chats" as Chats

TestCase {
    id: test
    name: "ChatRequests"

    QtObject {
        id: channel
        signal received(var page)
        property var calls: []

        function reset() {
            calls = []
        }

        function fetch(query) {
            calls = calls.concat([query])
        }
    }

    Chats.ChatRequests {
        id: requests
        reader: channel
        markdown: null
        port: 0
        active: true
    }

    SignalSpy {
        id: arrivals
        target: requests.queue
        signalName: "arrived"
    }

    SignalSpy {
        id: failures
        target: requests
        signalName: "failed"
    }

    function action(pid, version, chatKey = "") {
        return {
            kind: "permission",
            chatKey,
            pid,
            version
        }
    }

    /**
     * Каждый сценарий начинает с новой машины. Первый запрос уходит
     * при подключении даже до получения первого события.
     */
    function init() {
        requests.active = true
        requests.port = 0
        requests.port = 9000
        arrivals.clear()
        failures.clear()
        compare(channel.calls.length, 1)
        compare(channel.calls[0].kind, "waiting")
    }

    /**
     * Повторная доставка и возврат из фона не поднимают прежний тост.
     * У другой машины своё множество даже при совпадении pid и версии.
     */
    function test_dismissAndReconnect() {
        const rows = [action("a", "1"), action("b", "2")]
        channel.received({rows})
        compare(arrivals.count, 1)
        const queue = requests.queue
        queue.dismiss(queue.items[0].key)
        compare(queue.items.length, 2)
        compare(queue.toasts.length, 1)
        compare(queue.toasts[0].pid, "b")
        compare(channel.calls.length, 1)

        requests.active = false
        verify(!requests.canAnswer)
        requests.active = true
        verify(!requests.canAnswer)
        channel.received({rows})
        verify(requests.canAnswer)
        compare(arrivals.count, 1)
        compare(queue.toasts.length, 1)

        requests.port = 9001
        compare(queue.items.length, 0)
        channel.received({rows})
        compare(arrivals.count, 2)
        compare(queue.toasts.length, 2)
        queue.dismissAll()
        compare(queue.items.length, 2)
        compare(queue.toasts.length, 0)
    }

    /**
     * У чата один индикатор на все запросы. Закрытие тоста и ответ на один
     * из двух запросов оставляют отметку, смена машины сбрасывает её.
     */
    function test_waitingIds() {
        const permission = action("a", "1", "first")
        const question = {
            kind: "question",
            pid: "b",
            version: "1",
            chatKey: "first"
        }
        const other = action("c", "1", "second")

        channel.received({rows: [permission, question, other, action("d", "1")]})
        requests.queue.dismissAll()
        compare(Array.from(requests.waitingIds), ["first", "second"])

        requests.decide(requests.queue.items[0], true)
        channel.received({})
        compare(Array.from(requests.waitingIds), ["first", "second"])

        channel.received({rows: [other]})
        compare(Array.from(requests.waitingIds), ["second"])

        requests.port = 9001
        compare(requests.waitingIds.size, 0)
    }

    /**
     * Ответ снимка, начатого до события, не должен показать устаревшие
     * кнопки. Два клика и событие во время записи дают ровно один POST.
     */
    function test_coalescingAndVersion() {
        requests.refresh()
        requests.refresh()
        channel.received({rows: [action("old", "1")]})
        compare(requests.queue.items.length, 0)
        compare(channel.calls.length, 2)
        channel.received({rows: [action("a", "1")]})
        const first = requests.queue.items[0]
        requests.queue.dismiss(first.key)
        requests.refresh()
        channel.received({rows: [action("a", "2")]})
        compare(requests.queue.toasts.length, 1)
        requests.decide(first, true)
        compare(channel.calls.length, 3)

        const next = requests.queue.items[0]
        requests.decide(next, false)
        requests.decide(next, true)
        requests.refresh()
        compare(channel.calls.length, 4)
        compare(channel.calls[3].reply, {allow: false, expectedVersion: "2"})
        channel.received({})
        compare(requests.queue.items.length, 0)
        compare(channel.calls[4].kind, "waiting")
        channel.received({rows: []})
        compare(channel.calls.length, 5)
    }

    /**
     * Потерянная квитанция не закрывает карточку. Перечтение подтверждает,
     * что запрос ещё открыт, и только тогда возвращает доступ к кнопкам.
     */
    function test_errorAndRetry() {
        const rows = [action("a", "1")]
        channel.received({rows})
        const item = requests.queue.items[0]
        requests.decide(item, true)
        channel.received({error: "offline"})
        compare(channel.calls[2].kind, "waiting")
        compare(failures.count, 1)
        verify(!requests.canAnswer)
        channel.received({error: "offline"})
        compare(requests.queue.items.length, 1)
        requests.decide(item, true)
        compare(channel.calls.length, 3)
        requests.refresh()
        channel.received({rows})
        verify(requests.canAnswer)
        compare(arrivals.count, 1)
        requests.decide(item, true)
        channel.received({error: "expired"})
        compare(requests.queue.items.length, 0)
        compare(failures.count, 2)
        compare(channel.calls[5].kind, "waiting")
    }

    /**
     * Пустая форма MCP принимает только объявленные команды. Отказ не
     * выбирает постоянный допуск, обычный вопрос не принимает allow.
     */
    function test_confirmation() {
        const confirm = {
            kind: "confirmation",
            pid: "p",
            version: "3",
            actions: ["accept", "accept_session", "cancel"]
        }
        const question = {
            pid: "q",
            kind: "question",
            version: "1"
        }

        channel.received({rows: [confirm, question]})
        requests.decide(requests.queue.items[1], true)
        compare(channel.calls.length, 1)
        requests.decide(requests.queue.items[0], false)
        compare(channel.calls[1].reply, {action: "cancel", expectedVersion: "3"})
        channel.received({})
    }
}
