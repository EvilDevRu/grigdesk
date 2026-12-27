import QtQuick

/**
 * Работающие чаты выбранного подключения. Источник — серверный фильтр working=1
 * по всему каталогу, поэтому видны ходы из других окон и телефонов и запуски до
 * открытия этого окна. Страницы по 40 строк дочитываются до конца, между страницами
 * остаётся прежний список. Свои ходы добавляются к снимку сразу после подтверждения
 * приёма и остаются единственным источником для сервера без поддержки фильтра.
 * Модель не управляет ходами: отправка, остановка и смена подключения остаются
 * за локальными Operation и OperationMonitor.
 */
QtObject {
    id: running

    required property var reader
    // Подключение из общей подписки на события: 0 без связи или в фоне.
    required property int port
    // Идентификаторы чатов с подтверждёнными локальными ходами.
    required property var local
    // Во время пагинации строки списка используют последний целый снимок.
    property var snapshot: new Set()
    readonly property var ids: new Set([...snapshot, ...local])

    property bool supported: true
    // Машина последнего снимка: при смене список очищается до первого чтения.
    property int machine: 0
    property var sequence: null
    property bool queued: false
    property int backoff: 5000

    // Серия страниц ограничена, чтобы ошибочный курсор не превратился в бесконечный цикл.
    readonly property int limit: 100

    /**
     * Фильтр не смешивается с поиском и проектом левого списка: работающие чаты
     * собираются по всему подключению независимо от выбранных вкладок.
     */
    function query(archived, cursor) {
        return {
            module: "chats",
            kind: "list",
            filter: "working",
            archived: archived,
            search: "",
            project: "",
            cursor: cursor
        }
    }

    /**
     * Одна сверка читает активные чаты, затем, если в каталоге есть архив,
     * работающие архивные тем же фильтром. Повторные события во время серии
     * схлопываются в одну следующую сверку.
     */
    function load() {
        if (!port || !supported) {
            return
        }
        if (sequence) {
            queued = true
            return
        }

        repair.stop()
        sequence = {
            archived: false,
            ids: new Set(),
            cursor: "",
            pages: 0
        }
        reader.fetch(query(false, ""))
    }

    /**
     * События приходят сериями. Первый запуск таймера открывает окно сверки,
     * непрерывный поток не отложит чтение навсегда.
     */
    function refresh() {
        if (!port || !supported) {
            return
        }
        if (sequence) {
            queued = true
        } else if (!delay.running) {
            delay.start()
        }
    }

    /**
     * Ответ относится к текущей серии страниц. Поздний ответ прежнего подключения
     * или прежней серии отбрасывается: чтение уже сброшено при смене машины.
     */
    function receive(page) {
        const current = sequence

        if (!current || !port) {
            return
        }
        if (page.error || !page.rows) {
            fail()
            return
        }
        if (!page.filtersProtocol) {
            supported = false
            finish(new Set())
            return
        }

        for (const head of page.rows) {
            current.ids.add(head.id)
        }

        ++current.pages

        if (page.cursor && page.cursor !== current.cursor && current.pages < limit) {
            current.cursor = page.cursor
            reader.fetch(query(current.archived, page.cursor))
            return
        }
        if (!current.archived && (page.summary?.archived || 0) > 0) {
            current.archived = true
            current.cursor = ""
            current.pages = 0
            reader.fetch(query(true, ""))
            return
        }

        finish(current.ids)
    }

    /**
     * Публикуем все идентификаторы одним присваиванием после последней страницы.
     * Если за это время пришли события, проверяем состояние ещё раз.
     */
    function finish(result) {
        sequence = null
        snapshot = result
        backoff = 5000

        if (queued) {
            queued = false
            refresh()
        }
    }

    /**
     * При ошибке сохраняем предыдущий снимок. События ускоряют повтор,
     * при их отсутствии увеличиваем паузу до тридцати секунд.
     */
    function fail() {
        sequence = null

        if (queued) {
            queued = false
            refresh()
        } else {
            repair.interval = backoff
            backoff = Math.min(backoff * 2, 30000)
            repair.restart()
        }
    }

    /**
     * При потере связи сохраняем снимок до переподключения. При смене машины
     * очищаем его и отменяем чтения, чтобы не смешать одинаковые ключи чатов.
     */
    function restart() {
        reader.reset()
        repair.stop()
        delay.stop()
        sequence = null
        queued = false

        if (!port) {
            return
        }
        if (port !== machine) {
            machine = port
            snapshot = new Set()
            supported = true
            backoff = 5000
        }

        load()
    }

    onPortChanged: restart()

    property Connections listener: Connections {
        target: running.reader
        function onReceived(page) {
            running.receive(page)
        }
    }
    property Timer delay: Timer {
        interval: 300
        onTriggered: running.load()
    }
    property Timer repair: Timer {
        onTriggered: running.load()
    }
}
