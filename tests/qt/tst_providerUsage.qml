pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/state" as State

TestCase {
    id: test
    name: "ProviderUsage"

    QtObject {
        id: stub
        property var sent: []
        property int revoked: 0

        signal received(var page)

        function fetch(request) {
            sent = sent.concat([request])
        }

        function reset() {
            revoked++
        }
    }

    State.ProviderUsage {
        id: usage
        reader: stub
        active: false
    }

    State.Catalog {
        id: catalog
        reader: null
    }

    function init() {
        usage.active = false
        stub.sent = []
        stub.revoked = 0
    }

    /**
     * Ключ исполнителя отделён от подписи и идентификатора модели.
     * Порядок иконок определяется первым появлением в каталоге чата.
     */
    function test_providers() {
        catalog.models = [
            {provider: "A", id: "shared", providerName: "Agent", providerColor: "#00ffee"},
            {provider: "B", id: "shared"},
            {provider: "A", id: "extra"}
        ]

        compare(catalog.providers.length, 2)
        compare(catalog.providers[0].name, "Agent")
        compare(catalog.providers[0].id, "A")
        compare(catalog.providers[0].color, "#00ffee")
        compare(catalog.providers[1].name, "B")

        catalog.models = []
        compare(catalog.providers.length, 0)
    }

    /**
     * При входе уходит один запрос к кэшу. Повторный клик во время замера
     * игнорируется. Замеры соседей сохраняются без изменений.
     */
    function test_refresh() {
        usage.refresh("a")
        compare(stub.sent.length, 0)
        usage.active = true
        usage.refresh("a")
        usage.load()
        compare(stub.sent.length, 1)
        compare(stub.sent[0].module, "usage")
        compare(stub.sent[0].kind, "list")

        const previous = {measuredAt: 10}
        stub.received({rows: {a: previous}})
        usage.refresh("b")
        usage.refresh("b")
        usage.refresh("a")
        compare(stub.sent.length, 2)
        compare(stub.sent[1].kind, "refresh")
        compare(stub.sent[1].providerId, "b")
        compare(usage.checking, "b")
        stub.received({rows: {b: {measuredAt: 20}}})
        compare(usage.readings.get("a"), previous)
        compare(usage.readings.get("b").measuredAt, 20)
        verify(!usage.busy)

        usage.refresh("a")
        stub.received({error: "offline"})
        verify(usage.readings.get("a").stale)
        compare(usage.readings.get("a").measuredAt, 10)
        compare(usage.readings.get("b").measuredAt, 20)

        usage.refresh("a")
        stub.received({rows: {}})
        verify(!usage.readings.get("a"))
    }

    /**
     * Отсчёт соблюдает паузу вендора. Ни истечение времени, ни исчезновение
     * панели не отправляют запросов, и запоздалый результат не возвращает строки.
     */
    function test_pauseAndClose() {
        usage.active = true
        const later = Date.now() + 60000
        stub.received({rows: {
            a: {retryAt: later},
            b: {state: "unsupported"}
        }})

        usage.refresh("a")
        usage.refresh("b")
        compare(stub.sent.length, 1)
        const row = {lines: [{resetsAt: later}]}
        verify(!usage.expired(row))
        usage.now = later
        verify(usage.expired(row))
        verify(usage.expired({expiresAt: later - 1}))
        compare(stub.sent.length, 1)

        usage.refresh("a")
        compare(stub.sent.length, 2)
        usage.active = false
        compare(stub.revoked, 1)
        verify(!usage.busy)
        stub.received({rows: {a: {measuredAt: 100}}})
        compare(usage.readings.size, 0)
        usage.active = true
        compare(stub.sent[2].kind, "list")
    }

    /**
     * Сбой первого чтения допускает повтор только пассивного запроса.
     * Пустой серверный кэш уже разрешает проверку отдельного аккаунта.
     */
    function test_retry() {
        usage.active = true
        stub.received({error: "offline"})
        verify(usage.failed)
        usage.refresh("a")
        compare(stub.sent.length, 1)

        usage.load()
        compare(stub.sent[1].kind, "list")
        stub.received({rows: {}})
        verify(!usage.failed)
        usage.refresh("a")
        compare(stub.sent[2].providerId, "a")
    }
}
