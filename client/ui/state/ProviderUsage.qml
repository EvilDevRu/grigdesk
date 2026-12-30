import QtQuick

QtObject {
    id: usage

    required property var reader
    required property bool active
    property var watcher: null
    property bool showing: true
    property var resetReader: null
    property bool hasCodex: false

    property var readings: new Map()
    property string checking: ""
    property string errorId: ""
    property bool waiting: false
    property bool reading: false
    property bool ready: false
    property bool failed: false
    property double now: Date.now()
    property int liveRevision: 0
    property int loadRevision: 0

    readonly property bool loading: !ready && (waiting || reading)
    readonly property bool busy: waiting || reading || !!checking
    readonly property ResetForecast forecast: ResetForecast {
        active: usage.active && usage.hasCodex && (usage.reading || usage.ready || usage.failed)
        reader: usage.resetReader
        feed: usage
    }

    signal measured(string provider)
    signal resetNotice(var notice)

    /**
     * Снимки и подписка принадлежат подключению окна. Панель и настройки
     * используют один кэш даже после закрытия. Смена машины отзывает чтение.
     */
    onActiveChanged: {
        if (active) {
            waiting = !!watcher
            if (waiting) {
                fallback.start()
                subscribe()
            } else {
                load()
            }
        } else {
            fallback.stop()
            waiting = false
            retry.stop()
            if (watcher) {
                watcher.reset()
            }
            reader.reset()
            readings = new Map()
            checking = ""
            errorId = ""
            reading = false
            ready = false
            failed = false
        }
    }

    /**
     * Подписка не зависит от видимости панели и делит соединение с другими
     * подписками окна. В деморежиме потока нет, и watcher не передаётся.
     */
    function subscribe() {
        if (watcher) {
            watcher.fetch({
                module: "usage",
                kind: "watch"
            })
        }
    }

    /**
     * Сначала открываем поток, затем читаем кэш. Медленный вход в SSE
     * не должен задерживать первый снимок дольше секунды.
     */
    function initialLoad() {
        fallback.stop()
        waiting = false
        load()
    }

    /**
     * Первый вход и повтор после отказа используют одно и то же чтение.
     * Пустой кэш сам по себе не запускает ручных проверок.
     */
    function load() {
        if (!active || busy) {
            return
        }

        reading = true
        loadRevision = liveRevision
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

    // Старый баланс сохраняется только до смены ключа. Отменяем ожидающий
    // ответ и читаем снимок нового аккаунта через общий канал лимитов.
    function invalidateAccount(id) {
        if (!active || !id) {
            return
        }

        reader.reset()
        const next = new Map(readings)
        next.delete(id)
        readings = next
        reading = false
        checking = ""
        errorId = ""
        liveRevision += 1
        load()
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
        if (reading) {
            failed = !!page.error && !ready
            // Пока кэш летел, общий поток мог принести более новый снимок:
            // запоздалый пассивный ответ не откатывает принятую карту.
            if (!page.error && liveRevision === loadRevision) {
                readings = received
                ready = true
            }
            reading = false
            return
        }

        const id = checking
        const previous = readings.get(id)
        const current = received.get(id)
        const next = new Map(readings)
        if (page.error) {
            errorId = id
            next.set(id, Object.assign({}, previous, {
                state: "failed",
                stale: true
            }))
        } else {
            errorId = ""
            if (current) {
                next.set(id, current)
            } else {
                next.delete(id)
            }
        }

        readings = next
        checking = ""
        if (!page.error && current?.state === "ok" && current.lines?.length && !expired(current)
            && current.measuredAt > (previous?.measuredAt || 0)) {
            measured(id)
        }
    }

    /**
     * Полная карта из общего SSE-потока освежает соседние строки без запроса,
     * в том числе пока летит пассивное чтение: его запоздалый ответ не должен
     * откатить принятую карту. Незавершённая ручная проверка и её ошибка
     * остаются поверх карты: ответ ручной доставки виден только у выбранного.
     */
    function adopt(rows) {
        if (!active) {
            return
        }

        const next = new Map(Object.entries(rows || {}))
        if (checking) {
            const pending = readings.get(checking)
            if (pending) {
                next.set(checking, pending)
            } else {
                next.delete(checking)
            }
        }
        if (errorId) {
            const failedRow = readings.get(errorId)
            if (failedRow?.state === "failed") {
                next.set(errorId, failedRow)
            }
        }
        readings = next
        ready = true
        failed = false
        liveRevision += 1
        now = Date.now()
    }

    property Connections result: Connections {
        target: usage.reader

        function onReceived(page) {
            usage.receive(page)
        }
    }

    /**
     * Разрыв потока не валит панель: повторная подписка и пассивная сверка
     * возвращают сохранённые данные, пока сервер не пришлёт новый снимок.
     */
    property Connections live: Connections {
        target: usage.watcher

        function onReceived(page) {
            if (!usage.active) {
                return
            }
            if (page.error || page.end) {
                if (usage.waiting) {
                    usage.initialLoad()
                } else {
                    usage.resetNotice(page)
                }
                usage.retry.restart()
                return
            }
            if (page.sync) {
                usage.retry.stop()
                if (usage.waiting) {
                    usage.initialLoad()
                } else {
                    usage.resetNotice(page)
                    usage.load()
                }
                return
            }
            if (page.resetSync || page.resetReport) {
                usage.resetNotice(page)
                return
            }
            if (page.rows) {
                usage.adopt(page.rows)
            }
        }
    }

    property Timer fallback: Timer {
        interval: 1000
        onTriggered: usage.initialLoad()
    }

    property Timer retry: Timer {
        interval: 5000
        onTriggered: usage.subscribe()
    }

    property Timer clock: Timer {
        running: usage.active && usage.showing
        triggeredOnStart: true
        interval: 1000
        repeat: true
        onTriggered: usage.now = Date.now()
    }
}
