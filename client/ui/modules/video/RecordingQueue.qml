import QtQuick

QtObject {
    id: queue

    required property var readers
    required property bool demo
    property var parts: []
    property string error: ""
    property bool inspecting: false
    property bool processing: false
    property bool started: false
    property bool ready: false
    property bool reordered: false
    property int current: 0
    property int failures: 0
    property real fraction: 0

    readonly property var active: parts[current]
    readonly property var ids: parts.map(item => item.jobId)
    readonly property real bytes: parts.reduce((sum, item) => sum + item.bytes, 0)
    readonly property bool editable: !demo && !started && !inspecting
    signal assembled(var cues, real length)
    signal named(string title)

    // Очередь принадлежит встрече. Отложенный ответ предыдущей встречи
    // не должен изменить прогресс и список частей даже на том же сервере.
    function clear() {
        poll.stop()
        readers.videoFiles.reset()
        readers.videoJob.reset()
        inspecting = false
        processing = false
        ready = false
        started = false
        reordered = false
        current = 0
        failures = 0
        fraction = 0
        parts = []
        error = ""
    }

    // Демо открывается без выбора файлов. В нём нет URL, который
    // мог бы открыть локальную запись или уйти в сетевой запрос.
    function sample() {
        if (!demo) {
            return
        }
        parts = [
            {
                name: "altai-01.mp4",
                jobId: "demo-1",
                bytes: 184 * 1048576,
                seconds: 730,
                offset: 0
            },
            {
                name: "altai-02.mp4",
                jobId: "demo-2",
                bytes: 126 * 1048576,
                seconds: 500,
                offset: 730
            }
        ]
    }

    // Обрабатываем системный диалог и перетаскивание одним путём.
    // Длинный список отбрасываем до чтения метаданных файлов.
    function inspect(urls: var) {
        if (!editable || !urls.length) {
            return
        }
        if (urls.length + parts.length > 12) {
            error = "videoLimit"
            return
        }
        error = ""
        inspecting = true
        readers.videoFiles.fetch({
            module: "video",
            kind: "files",
            urls: Array.from(urls, String)
        })
    }

    // Время изменения задаёт начальный порядок серии файлов. Пользователь
    // может переставить части вручную до запуска распознавания.
    function append(rows) {
        const existing = new Set(parts.map(part => part.url))
        const fresh = []
        for (const row of rows) {
            if (!existing.has(row.url)) {
                fresh.push(row)
                existing.add(row.url)
            }
        }
        if (!fresh.length) {
            error = "videoDuplicate"
            return
        }
        const first = !parts.length
        const merged = parts.concat(fresh)
        if (!reordered) {
            merged.sort((a, b) => a.modified - b.modified || a.name.localeCompare(b.name))
        }
        parts = merged
        if (first) {
            named(parts[0].name.replace(/\.[^.]*$/, ""))
        }
    }

    // После запуска порядок фиксирован, поскольку от него зависят
    // временные метки модели, фрагментов и текста расшифровки.
    function change(index, delta) {
        if (!editable || !parts[index] || (delta && !parts[index + delta])) {
            return
        }
        const items = parts.slice()
        const removed = items.splice(index, 1)
        if (delta) {
            items.splice(index + delta, 0, removed[0])
            reordered = true
        } else if (items.length < 2) {
            reordered = false
        }
        parts = items
        error = ""
    }

    // При повторе после обрыва опроса сохраняем полученный jobId.
    // Загружаем заново только часть, для которой нет живого задания.
    function start() {
        if (processing || inspecting || ready || !active) {
            return
        }
        started = true
        error = ""
        failures = 0
        processing = true
        next()
    }

    // В работе ровно одна часть. Отсутствие прогресса у распознавателя
    // не означает нулевую длительность или потерю задания.
    function next() {
        if (active.jobId) {
            readers.videoJob.fetch({
                module: "video",
                kind: "status",
                jobId: active.jobId
            })
        } else {
            readers.videoJob.fetch({
                module: "video",
                kind: "upload",
                url: active.url,
                bytes: active.bytes,
                modified: active.modified
            })
        }
    }

    // Замена строки уведомляет все представления очереди. Остальные
    // строки сохраняют свои метаданные и номера завершённых заданий.
    function update(values) {
        const items = parts.slice()
        items[current] = Object.assign({}, active, values)
        parts = items
    }

    // Временный сетевой сбой допускает повтор только безопасного опроса.
    // Завершившееся с ошибкой задание уже нельзя продолжить по прежнему номеру.
    function fail(page) {
        if (active.jobId && page.error === "offline" && ++failures < 5) {
            poll.restart()
            return
        }
        if (page.status === "failed" || page.error === "videoExpired") {
            update({jobId: ""})
            fraction = 0
        }
        processing = false
        error = page.error
    }

    // Сквозную шкалу строим один раз из готовых частей. Сегменты сохраняют
    // исходный порядок, чтобы номера из плана указывали на те же реплики.
    function finish() {
        const cues = []
        let offset = 0
        const files = []
        for (const item of parts) {
            for (const row of item.segments) {
                cues.push({
                    start: row.start + offset,
                    end: row.end + offset,
                    text: row.text
                })
            }
            files.push(Object.assign({}, item, {
                offset: offset,
                segments: undefined
            }))
            offset += item.seconds
        }
        parts = files
        processing = false
        ready = true
        assembled(cues, offset)
    }

    // Ответ загрузки и последующие статусы разделяют одну очередь.
    // Следующий опрос назначаем только после завершения предыдущего.
    function receive(page) {
        if (!processing) {
            return
        }
        if (page.error) {
            fail(page)
            return
        }
        failures = 0
        if (page.jobId) {
            update({jobId: page.jobId})
            next()
        } else if (page.status === "running") {
            const p = page.progress
            fraction = p ? Math.min(1, p.done / p.total) : 0
            poll.restart()
        } else if (page.status === "done") {
            update({
                seconds: page.duration || 0,
                segments: page.segments || [],
                done: true
            })
            fraction = 0
            if (current + 1 === parts.length) {
                finish()
            } else {
                current++
                next()
            }
        } else {
            fail({error: "invalid"})
        }
    }

    property Timer poll: Timer {
        interval: 1800
        onTriggered: queue.next()
    }

    property Connections fileListener: Connections {
        target: queue.readers.videoFiles
        function onReceived(page) {
            if (!queue.inspecting) {
                return
            }
            queue.inspecting = false
            if (page.error) {
                queue.error = page.error
            } else {
                queue.append(page.rows)
            }
        }
    }

    property Connections jobListener: Connections {
        target: queue.readers.videoJob
        function onReceived(page) {
            queue.receive(page)
        }
    }
}
