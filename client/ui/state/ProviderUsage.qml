import QtQuick

QtObject {
    id: usage

    required property var reader
    required property bool active

    property var readings: new Map()
    property string checking: ""
    property bool loading: false
    property bool failed: false
    property double now: Date.now()

    readonly property bool busy: loading || !!checking

    signal measured(string provider)

    /**
     * Пока панель открыта, меняется только местный отсчёт до сброса.
     * Переход на другой сервер и закрытие отзывают даже уже запущенное чтение.
     */
    onActiveChanged: {
        if (active) {
            load()
        } else {
            reader.reset()
            readings = new Map()
            checking = ""
            loading = false
            failed = false
        }
    }

    /**
     * Первый вход и повтор после отказа используют одно и то же чтение.
     * Пустой кэш сам по себе не запускает ручных проверок.
     */
    function load() {
        if (!active || busy) {
            return
        }

        loading = true
        failed = false
        reader.fetch({
            module: "usage",
            kind: "list"
        })
    }

    /**
     * Сервер задаёт паузу после отказа. Повторный клик не ставится в очередь,
     * чтобы поздняя проверка не вытеснила результат текущей в PageReader.
     */
    function refresh(id) {
        const row = readings.get(id)
        if (!active || busy || failed || !id || row?.state === "unsupported" || row?.retryAt > now) {
            return
        }

        checking = id
        reader.fetch({
            module: "usage",
            kind: "refresh",
            providerId: id
        })
    }

    function expired(row) {
        return !!row && (row.stale || row.expiresAt > 0 && row.expiresAt < now
            || !!row.lines?.some(line => line.resetsAt > 0 && line.resetsAt <= now))
    }

    /**
     * При сетевом отказе сохраняем прошлые числа с отметкой об ошибке.
     * Успешный ответ без ключа, напротив, означает отсутствие замера.
     */
    function receive(page) {
        if (!busy) {
            return
        }

        const received = new Map(Object.entries(page.rows || {}))
        now = Date.now()
        if (loading) {
            failed = !!page.error
            readings = received
            loading = false
            return
        }

        const id = checking
        const previous = readings.get(id)
        const current = received.get(id)
        const next = new Map(readings)
        if (page.error) {
            next.set(id, Object.assign({}, previous, {
                state: "failed",
                stale: true
            }))
        } else if (current) {
            next.set(id, current)
        } else {
            next.delete(id)
        }

        readings = next
        checking = ""
        if (!page.error && current?.state === "ok" && current.lines?.length && !expired(current)
            && current.measuredAt > (previous?.measuredAt || 0)) {
            measured(id)
        }
    }

    property Connections result: Connections {
        target: usage.reader

        function onReceived(page) {
            usage.receive(page)
        }
    }

    property Timer clock: Timer {
        running: usage.active
        interval: 1000
        repeat: true
        onTriggered: usage.now = Date.now()
    }
}
