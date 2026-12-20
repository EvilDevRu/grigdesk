import QtQuick
import "../../state"

// Раздел выгружается при переходе в чат. До завершения задания его состояние,
// подписка на события и очередь записей остаются у окна.
Operation {
    id: session
    required property var nav
    readonly property var labels: nav.labels
    readonly property var readers: nav.desk.readers
    readonly property bool local: nav.desk.localMode

    property bool opened: false
    property bool fetching: false
    property bool pending: false
    property bool queued: false
    property bool watching: false
    property string failure: ""
    property double updated: 0
    property var data: null
    property var pipeline: []
    property string pipelineKey: ""
    property double checked: 0
    property string focusTask: ""
    property string preferred: ""
    readonly property var entries: data?.sandboxes || []
    readonly property var jobs: data?.jobs || []
    readonly property var profiles: data?.profiles || []
    readonly property var active: jobs.filter(j => j.state === "running")
    readonly property var tracked: active.find(j => j.task === preferred) || active[0]
    // Потеря связи снимает блокировку смены порта, но не отменяет проверку
    // результата на том же сервере после восстановления соединения.
    readonly property bool needed: opened || pending || !!tracked
    readonly property bool writable: !!data && !failure && !pending

    signal problem(string reason)
    signal finished(var reply)
    signal reveal(string task)
    signal refreshed()

    registry: nav.desk.operations
    running: pending || (!!tracked && !failure)
    symbol: "sandboxes"
    label: tracked ? summary(tracked) + (active.length > 1 ? "  +" + (active.length - 1) : "")
        : labels.sandboxes
    description: tracked ? [label, tracked.actionLabel, tracked.label].filter(Boolean).join(" · ") : label
    onActivate: {
        const task = tracked?.task || ""
        nav.choose(nav.allLeft.find(item => item.id === "sandboxes"))
        reveal(task)
    }

    /**
     * В шапке показываем вид операции и текущий шаг. Длинные названия
     * действий профиля остаются в подсказке и в карточке.
     */
    function summary(job) {
        const action = job.action === "up" ? labels.sandboxUp
            : job.action === "down" ? labels.sandboxDown : labels.sandboxRun
        const part = job.total ? " · " + job.index + "/" + job.total : ""
        return action + " #" + job.task + part
    }

    /**
     * На новой установке не должно остаться даже заголовков предыдущих стендов.
     * Смена порта при отправке команды блокируется общим реестром операций.
     */
    function clear() {
        stop()
        data = null
        updated = 0
        failure = ""
        preferred = ""
        focusTask = ""
        pipeline = []
        if (opened) {
            refresh()
        }
    }

    /**
     * Отзываем только очереди чтения. После фактической отправки команды
     * необходимо дождаться ответа, в том числе при закрытии раздела.
     */
    function stop() {
        poll.stop()
        resume.stop()
        readers.sandboxOverview.reset()
        readers.sandboxWatch.reset()
        readers.sandboxPipeline.reset()
        fetching = false
        queued = false
        watching = false
        pipelineKey = ""
        checked = 0
    }

    /**
     * Первую загрузку запускает открытие страницы. Без активной работы
     * закрытый раздел не занимает поток ожидания и не опрашивает сервер.
     */
    function attach(value) {
        opened = value
        checked = 0
        if (opened) {
            refresh()
        } else {
            readers.sandboxPipeline.reset()
            if (!needed) {
                stop()
            }
        }
    }

    /**
     * За серию событий выполняется одно дополнительное чтение. Уже начатый
     * снимок не отменяем, иначе частый прогресс мог бы вытеснять все ответы.
     */
    function refresh(force = false) {
        if (!needed) {
            return
        }
        if (force) {
            checked = 0
        }
        if (fetching || pending) {
            queued = true
            return
        }
        poll.stop()
        queued = false
        fetching = true
        readers.sandboxOverview.fetch({
            module: "sandboxes",
            kind: "overview"
        })
    }

    function subscribe() {
        if (local && needed && !watching && !resume.running && failure !== "access") {
            watching = true
            readers.sandboxWatch.fetch({
                module: "sandboxes",
                kind: "watch"
            })
        }
    }

    /**
     * Графы конвейера меняются реже отдельных шагов задания. При смене набора
     * стендов отзываем старый запрос и не используем чужую подпись приёмки.
     */
    function checkPipeline() {
        const items = entries.filter(e => e.owner === "pipeline").map(e => ({
            task: e.task,
            profile: e.profile
        }))
        const key = JSON.stringify(items)
        if (key !== pipelineKey) {
            pipelineKey = key
            pipeline = []
            readers.sandboxPipeline.reset()
            checked = 0
        }
        if (!opened || !items.length || updated - checked < 15000) {
            return
        }
        checked = updated
        readers.sandboxPipeline.fetch({
            module: "sandboxes",
            kind: "pipeline",
            pipeline: items
        })
    }

    /**
     * После временного сбоя помечаем предыдущие данные устаревшими и запрещаем запись.
     * При потере доступа сразу убираем из окна все сведения, включая пути и журнал.
     */
    function receive(reply) {
        fetching = false
        const reported = failure
        failure = reply.error || (reply.overview ? "" : "invalid")
        if (!failure && reply.overview) {
            const previous = active
            data = reply.overview
            updated = Date.now()
            checkPipeline()
            refreshed()
            if (!opened && previous.some(old => jobs.some(j => j.task === old.task
                    && j.startedAt === old.startedAt && j.state === "failed"))) {
                problem("sandboxBackgroundFailed")
            }
        } else {
            if (!opened && reported !== failure) {
                problem(failure)
            }
            if (failure === "access") {
                data = null
                pipeline = []
                updated = 0
                stop()
                return
            }
        }

        if (!needed) {
            stop()
            return
        }
        subscribe()
        if (queued) {
            refresh()
        } else if (local || tracked || failure) {
            poll.interval = failure ? 10000 : tracked ? (local ? 3000 : 800) : 30000
            poll.restart()
        }
    }

    /**
     * Отзываем снимок, начатый до подтверждения. Он не должен затереть
     * возвращённое сервером задание между нажатием и первым событием.
     */
    function submit(query) {
        if (!writable) {
            return
        }
        pending = true
        readers.sandboxOverview.reset()
        fetching = false
        poll.stop()
        readers.sandboxWrite.fetch(Object.assign({}, query, {
            module: "sandboxes",
            confirmed: true
        }))
    }

    /**
     * До появления записи реестра используем номер из ответа на подъём.
     * Любой исход команды ведёт к чтению, без автоматического повтора записи.
     */
    function complete(reply) {
        const job = reply.job
        if (reply.error === "access") {
            pending = false
            receive(reply)
            finished(reply)
            return
        }
        if (job && data) {
            preferred = job.task
            const rest = jobs.filter(j => j.task !== job.task)
            data = Object.assign({}, data, {jobs: [job].concat(rest)})
            if (!opened) {
                focusTask = job.task
            }
        } else if (reply.error && !opened) {
            problem(reply.error)
        }
        pending = false
        finished(reply)
        if (needed) {
            refresh(true)
        } else {
            stop()
        }
    }

    property Timer poll: Timer {
        onTriggered: session.refresh()
    }
    property Timer resume: Timer {
        onTriggered: session.subscribe()
    }
    property Connections overviewReader: Connections {
        target: session.readers.sandboxOverview
        function onReceived(reply) {
            session.receive(reply)
        }
    }
    property Connections tasksReader: Connections {
        target: session.readers.sandboxPipeline
        function onReceived(reply) {
            session.pipeline = reply.rows || []
        }
    }
    property Connections writer: Connections {
        target: session.readers.sandboxWrite
        function onReceived(reply) {
            session.complete(reply)
        }
    }
    property Connections watcher: Connections {
        target: session.readers.sandboxWatch
        /**
         * Один ответ завершает ожидание события. Повторно подписываемся
         * с задержкой, чтобы оборванный поток не создавал цикл запросов.
         */
        function onReceived(reply) {
            session.watching = false
            if (session.needed) {
                session.resume.interval = reply.error ? 5000 : 150
                session.resume.restart()
                if (reply.changed) {
                    session.refresh()
                }
            }
        }
    }
}
