import QtQuick

QtObject {
    id: feed
    required property var host
    readonly property var desk: host.nav.desk
    readonly property var readers: desk.readers
    readonly property var writer: desk.boardWriter
    readonly property bool busy: reading || queue.length > 0 || !!first.driver || !!second.driver
    readonly property bool showLoading: busy && !background
    readonly property var errors: sources.filter(item => item.error || (!item.loading && !item.source))
    // Форму можно открыть по известному адресу во время фонового чтения.
    // Допуск к отправке проверяется отдельно через writable.
    readonly property var targets: sources.filter(item =>
        !error && !item.error && item.source && item.caps.create)

    property var sources: []
    property string primary: ""
    property string error: ""
    property bool active: false
    property bool reading: false
    property bool background: false
    property bool deferred: false
    property var queue: []
    signal loaded(string id)
    signal settled()
    signal invalidated(string id)

    function source(id) {
        return sources.find(item => item.id === id)
    }

    function writable(item) {
        return !!item?.source && !error && !item.error && !item.loading && !reading
    }

    // После ветки могут ещё читаться подробности выбранной задачи.
    // Ошибку, ручное обновление и запись не маскируем под фоновую проверку.
    function checking(id, pending = false) {
        const item = source(id)
        return background && !writer.running && !error && !!item?.source && !item.error
            && (reading || item.loading || pending)
    }

    function address(item, kind, id = "") {
        return {
            module: "board",
            kind,
            driver: item.id,
            generation: item.generation,
            source: item.source,
            id
        }
    }

    function matches(item, query) {
        return !!item && item.id === query.driver && item.source === query.source
            && item.generation === query.generation
    }

    function start() {
        active = true
        refresh()
    }

    // Уход со страницы отключает привязку прогонов к задачам доски.
    // Ожидание событий и очередь записи принадлежат окну.
    function stop() {
        active = false
        readers.boardDetail.reset()
        readers.boardExtra.reset()
        readers.boardGroups.reset()
        first.reset()
        second.reset()
        queue = []
    }

    // В каталоге есть и отключённые пакеты. Нужный порядок и список
    // включённых подключений уже проверены в Go, включая пустой список.
    function refresh(quiet = false) {
        if (!active) {
            return
        }
        if (writer.running) {
            deferred = true
            return
        }
        deferred = false
        background = quiet

        if (!quiet && needsRuns) {
            runs.refresh()
        }

        reading = true
        first.reset()
        second.reset()
        queue = []
        host.reader.reset()
        host.reader.fetch({module: "board", kind: "catalog"})
    }

    // Отказ конкретной доски можно повторить отдельно. При замене
    // пакета сначала требуется сверить весь каталог и его поколения.
    function retry(id) {
        const previous = source(id)
        if (!previous || error || previous.generation == null || previous.error === "expired") {
            refresh()
            return
        }
        if (!active || previous.loading || reading || writer.running) {
            return
        }
        update(id, {loading: true})
        queue = queue.concat([id])
        background = false
        dispatch()
    }

    function update(id, changes) {
        sources = sources.map(item => item.id === id ? Object.assign({}, item, changes) : item)
    }

    // Не переносим содержимое старого подключения на новую версию пакета,
    // даже если у них совпадают имя, задачи и идентификатор драйвера.
    function catalog(reply) {
        if (!active || !reading) {
            return
        }
        error = reply.error || ""
        if (error) {
            if (error !== "offline") {
                sources.forEach(item => invalidated(item.id))
                sources = []
                primary = ""
            } else {
                sources = sources.map(item => Object.assign({}, item, {loading: false, error: error}))
            }
            reading = false
            settled()
            return
        }

        const rows = Array.from(reply.rows)
        primary = reply.default || ""
        for (const old of sources) {
            if (!rows.some(item => item.id === old.id && item.generation === old.generation
                    && item.dataRevision === old.dataRevision)) {
                invalidated(old.id)
            }
        }
        sources = rows.map((item, index) => {
            const old = source(item.id)
            const same = old && item.generation != null && item.generation === old.generation
                && item.dataRevision === old.dataRevision
            const blank = {
                rows: [],
                caps: {},
                source: "",
                personal: {},
                updated: 0
            }

            return Object.assign({}, same ? old : blank, item, {
                index,
                loading: item.generation != null,
                error: item.generation == null ? "boardMissing" : same ? old.error : ""
            })
        })
        queue = sources.filter(item => item.loading).map(item => item.id)
        reading = false
        dispatch()
    }

    // Первые две ветки читаются независимо. Следующая занимает свободную
    // очередь, не дожидаясь самого медленного из предыдущих ответов.
    function dispatch() {
        for (const channel of [first, second]) {
            if (!channel.driver && queue.length) {
                const item = source(queue[0])
                queue = queue.slice(1)
                channel.load(item, background)
            }
        }
        if (!busy) {
            settled()
        }
    }

    // Ответ на одну команду не должен сбросить соседние личные отметки.
    // При перекрывающихся чтениях принимаем только последнюю ревизию.
    function merge(previous, incoming, partial) {
        const result = {}
        for (const key of ["favorites", "seen", "shelf"]) {
            const before = previous?.[key]
            const after = incoming?.[key]
            if ((partial && !after) || (before && after && before.revision > after.revision)) {
                result[key] = before
            } else if (after) {
                result[key] = after
            }
        }
        return result
    }

    // При обрыве связи оставляем проверенный снимок только для чтения.
    // Отказ в доступе, смена владельца или испорченный ответ снимают его.
    function accept(id, reply) {
        const old = source(id)
        if (!active || !old) {
            return
        }
        const failed = reply.error || ""
        const stale = failed === "offline" && !!old.source
        const owner = reply.unchanged ? old.source : reply.source || ""
        if (!stale && old.source && old.source !== owner) {
            invalidated(id)
        }
        const changes = {loading: false, error: failed}
        if (reply.unchanged) {
            changes.updated = Date.now()
        } else if (!stale) {
            changes.snapshotId = reply.snapshotId || ""
            changes.source = owner
            changes.rows = Array.from(reply.rows || [])
            changes.caps = reply.capabilities || {}
            changes.updated = failed ? 0 : Date.now()
            changes.personal = merge(old.source === owner ? old.personal : null, reply.personal, false)
        }
        update(id, changes)
        loaded(id)
        dispatch()
    }

    // Запись сверяется со своим адресом. Личные метки уже содержат
    // подтверждённую ревизию, перечитывать всю доску для звезды не нужно.
    function written(query, reply) {
        if (!active) {
            return
        }
        const current = source(query.driver)
        if (reply.personal && matches(current, query)) {
            update(current.id, {
                personal: merge(current.personal, reply.personal, true),
                snapshotId: ""
            })
        }
        if (deferred || reply.error === "expired" || reply.error === "access") {
            refresh()
        } else if (!reply.personal && !reply.error) {
            retry(query.driver)
        } else if (reply.error === "boardUnconfirmed") {
            retry(query.driver)
        }
    }

    // У синтетических задач деморежима нет связанных попыток. Для сервера
    // достаточно одного чтения после появления первой подтверждённой доски.
    readonly property var runs: desk.taskRuns
    readonly property bool needsRuns: active && desk.localMode
        && sources.some(item => item.source && !item.error && item.rows.length)
    property BoardBranch first: BoardBranch {
        reader: feed.readers.boardFirst
        onReceived: (id, reply) => feed.accept(id, reply)
    }
    property BoardBranch second: BoardBranch {
        reader: feed.readers.boardSecond
        onReceived: (id, reply) => feed.accept(id, reply)
    }
    property Connections listener: Connections {
        target: feed.host.reader
        function onReceived(reply) {
            feed.catalog(reply)
        }
    }
}
