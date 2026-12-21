pragma ComponentBehavior: Bound
import QtQuick
import "../../state" as State

QtObject {
    id: session

    required property var nav
    required property var readers
    required property var registry
    required property bool available
    readonly property var labels: nav.labels
    readonly property bool demo: nav.desk.port === 0
    readonly property bool multimedia: nav.desk.multimedia
    property int step: 0
    property string title: ""
    property string hint: ""
    property bool initialized: false
    property bool suggesting: false
    property bool settingsLoading: false
    property string settingsError: ""
    property string modelName: ""
    property bool planning: false
    property string planError: ""
    property bool truncated: false
    property var drafts: []
    property int selected: -1
    readonly property var draft: drafts[selected] || null
    readonly property var remaining: drafts.filter(item => !item.created)
    readonly property bool working: queue.processing || planning || !!evidence.cutting || target.writing
    readonly property string name: title.trim() || labels.videoMeeting

    readonly property RecordingQueue queue: RecordingQueue {
        readers: session.readers
        demo: session.demo
        onNamed: value => {
            if (!session.title) {
                session.title = value
            }
        }
        onAssembled: (cues, length) => {
            session.clock.load(cues, length)
            if (session.demo) {
                session.clock.seek(522)
            }
            session.step = 1
            if (session.suggesting && session.modelName && cues.length) {
                session.plan()
            }
        }
    }

    readonly property MeetingClock clock: MeetingClock {}
    readonly property MeetingTarget target: MeetingTarget {
        readers: session.readers
        labels: session.labels
        onChanged: session.drafts.forEach(item => item.clearAssignment())
        onFailed: item => session.select(session.drafts.indexOf(item))
    }

    readonly property MeetingEvidence evidence: MeetingEvidence {
        readers: session.readers
        demo: session.demo
        queue: session.queue
    }

    readonly property Component draftType: Component {
        MeetingDraft {}
    }

    readonly property State.Operation operation: State.Operation {
        registry: session.registry
        running: session.working
        symbol: "video"
        label: session.labels.video
        description: session.name
        onActivate: {
            const entry = session.nav.tools.find(item => item.id === "video")
            if (entry) {
                session.nav.choose(entry)
            }
        }
    }

    onAvailableChanged: {
        if (!available && initialized) {
            reset()
        }
    }

    // Встреча живёт в окне. При переходе между разделами повторно
    // не запускаем модель и не теряем выбранное место или правки.
    function enter() {
        if (!available || initialized) {
            return
        }
        initialized = true
        if (demo) {
            title = labels.videoExample
            hint = labels.videoExampleHint
            queue.sample()
        }
        settings()
    }

    function settings() {
        settingsLoading = true
        settingsError = ""
        readers.videoSettings.fetch({
            module: "video",
            kind: "settings"
        })
    }

    // Состояние изолировано по подключению. Очистка прекращает клиентское
    // ожидание и не обещает остановить уже принятое сервером задание.
    function reset() {
        initialized = false
        step = 0
        readers.videoSettings.reset()
        readers.videoPlan.reset()
        evidence.clear()
        target.clear()
        queue.clear()
        clock.load([], 0)
        const previous = drafts
        selected = -1
        drafts = []
        previous.forEach(item => item.destroy())
        title = ""
        hint = ""
        planning = false
        planError = ""
        settingsError = ""
        settingsLoading = false
        modelName = ""
        suggesting = false
        truncated = false
    }

    // Общее сообщение об отказе адресовано чату. Встреча и доска
    // указывают на те действия, которые доступны на текущем шаге.
    function message(code) {
        if (code === "rejected") {
            return labels.videoFailed
        }
        if (code === "expired") {
            return labels.boardExpired
        }
        return code && typeof labels[code] === "string" ? labels[code] : labels.invalid
    }

    // У русских числительных от 11 до 14 форма не зависит от последней
    // цифры. В английском единственное число применяется только к единице.
    function countText(count, one, few, many) {
        const tail = count % 100
        let form = many
        if (nav.desk.language !== "ru") {
            form = count === 1 ? one : many
        } else if (tail < 11 || tail > 14) {
            const digit = count % 10
            form = digit === 1 ? one : digit >= 2 && digit <= 4 ? few : many
        }
        return form.replace("{count}", count)
    }

    function size(bytes) {
        const unit = bytes < 1048576 ? 1024 : 1048576
        const value = Number(bytes / unit).toLocaleString(Qt.locale(nav.desk.language), "f", 1)
        return value + " " + (unit === 1024 ? labels.videoKB : labels.videoMB)
    }

    // Модель получает только список заданий и явное уточнение. При
    // отказе остаются и расшифровка, и все внесённые вручную черновики.
    function plan() {
        if (planning || !queue.ready || !clock.cues.length || !modelName || target.writing) {
            return
        }
        planning = true
        planError = ""
        readers.videoPlan.fetch({
            module: "video",
            kind: "plan",
            jobIds: queue.ids,
            hint: hint.trim()
        })
    }

    // План можно дополнить вручную ещё до ответа модели. При повторном
    // запросе не перезаписываем отредактированные или поставленные задачи.
    function applyPlan(page) {
        planning = false
        if (page.error) {
            truncated = false
            planError = page.error
            return
        }
        truncated = !!page.truncated
        const rows = drafts.slice()
        for (const task of page.tasks || []) {
            const at = task.at ?? -1
            if (rows.some(item => item.title === task.title && item.at === at)) {
                continue
            }
            rows.push(draftType.createObject(session, {
                title: task.title,
                description: task.description,
                reason: task.reason,
                confidence: task.confidence,
                at: at,
                segments: task.segments || [],
                frame: task.frame
            }))
        }
        if (rows.length === drafts.length) {
            planError = "videoNoTasks"
        }
        drafts = rows
    }

    // Метка на записи и ссылка из реплики используют одну связь с задачей.
    // Модель может сослаться на несколько реплик, включая соседние части.
    function linked(row) {
        if (!row) {
            return -1
        }
        return drafts.findIndex(item => item.segments.includes(row.number)
            || (item.at >= 0 && clock.locate(item.at) === row.number - 1))
    }

    function quote(item) {
        const cue = item.segments[0] || (item.at >= 0 ? clock.locate(item.at) + 1 : 0)
        return clock.cues[cue - 1]?.text || ""
    }

    // Переход на третий шаг впервые загружает права трекера. Проверку
    // исходной записи можно делать и без настроенной доски.
    function select(index) {
        if (!drafts[index]) {
            return
        }
        selected = index
        step = 2
        evidence.show(draft)
        if (!target.ready && !target.loading && !target.error) {
            target.load()
        }
    }

    // Черновик из выбранной реплики сохраняет и текст, и точное время.
    // Пустая ручная задача не получает ложной привязки к началу записи.
    function add(row) {
        if (!queue.ready || target.writing) {
            return
        }
        const data = row ? {
            title: row.text.trim().slice(0, 120),
            description: row.text + "\n\n" + labels.videoAt + " " + clock.time(row.start),
            at: row.start,
            segments: [row.number]
        } : {}
        drafts = drafts.concat([draftType.createObject(session, data)])
        select(drafts.length - 1)
    }

    // При удалении показываем соседний черновик. Если удалён последний,
    // оставляем пользователя в расшифровке на выбранной метке.
    function remove() {
        if (!draft || draft.locked || evidence.cutting === draft || target.writing) {
            return
        }
        const old = draft
        const next = Math.min(selected, drafts.length - 2)
        drafts = drafts.filter(item => item !== old)
        if (next < 0) {
            selected = -1
            go(1)
        } else {
            select(next)
        }
        old.destroy()
    }

    // При возврате из задачи фильтр не должен скрывать нужную реплику.
    // Прямое переключение шагов сохраняет поиск и позицию человека.
    function review(at) {
        clock.filter = ""
        clock.plain = false
        clock.follow = true
        go(1)
        clock.seek(at)
    }

    // Переход на шаг задач открывает выбранный или связанный черновик.
    // В пустом списке сразу предоставляем форму ручного ввода.
    function go(index) {
        if (index && !queue.ready) {
            return
        }
        if (index === 2) {
            if (drafts.length) {
                select(selected >= 0 ? selected : Math.max(0, linked(clock.current)))
            } else {
                add(null)
            }
        } else {
            evidence.show(null)
            step = index
        }
    }

    property Connections settingsListener: Connections {
        target: session.readers.videoSettings
        function onReceived(page) {
            session.settingsLoading = false
            session.settingsError = page.error || ""
            session.modelName = page.model || ""
            session.suggesting = !!session.modelName && !session.queue.started
        }
    }

    property Connections planListener: Connections {
        target: session.readers.videoPlan
        function onReceived(page) {
            session.applyPlan(page)
        }
    }
}
