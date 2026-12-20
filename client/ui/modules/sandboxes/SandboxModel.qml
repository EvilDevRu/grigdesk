import QtQuick
import "../../theme"

QtObject {
    id: view
    required property var session
    required property var catalog

    readonly property var labels: session.labels
    property string search: ""
    property string project: ""
    property string filter: ""
    property string selected: ""
    property bool recent: false
    property double now: Date.now()

    readonly property var filters: [
        option("", labels.sandboxAll),
        option("running", labels.working),
        option("waiting", labels.sandboxWaiting),
        option("error", labels.sandboxErrors),
        option("manual", labels.sandboxManuals),
        option("pipeline", labels.pipeline),
        option("inactive", labels.sandboxInactive),
        option("unknown", labels.sandboxUnknown)
    ]
    readonly property var rows: combine()
    readonly property var stands: rows.filter(r => !r.history)
    readonly property var history: rows.filter(r => r.history)
    readonly property var projects: options()
    readonly property bool filtered: !!search.trim() || !!project || !!filter
    readonly property var matches: rows.filter(r => accepts(r))
    readonly property var visible: matches.filter(r => r.history === recent)
    readonly property var current: visible.find(r => r.key === selected) || visible[0] || null
    readonly property var allowed: session.profiles.filter(p => p.canRaise)
    readonly property var removable: session.profiles.filter(p => p.canDismantle)

    property Timer clock: Timer {
        interval: view.session.active.length ? 1000 : 30000
        running: view.session.opened
        repeat: true
        onTriggered: view.now = Date.now()
    }

    function projectTitle(id) {
        return id ? catalog.project(id)?.title || id : labels.sandboxNoOwner
    }

    function option(id, label) {
        return {
            id,
            label
        }
    }

    function choice(profile) {
        const name = projectTitle(profile.id)
        return option(profile.id, name === profile.id ? name : name + " · " + profile.id)
    }

    /**
     * Профиль без стенда остаётся доступен в форме создания. В фильтр
     * списка попадают только фактические группы, включая неизвестного владельца.
     */
    function options() {
        const options = [option("", labels.allProjects)]
        const seen = new Set()
        for (const row of rows) {
            if (!seen.has(row.profile)) {
                seen.add(row.profile)
                options.push(option(row.profile || "?", row.project))
            }
        }
        if (project && !options.some(p => p.id === project)) {
            options.push(option(project, projectTitle(project === "?" ? "" : project)))
        }
        return options
    }

    /**
     * Сначала показываем запись реестра, а до её появления — сам подъём.
     * Задания без действующего стенда доступны отдельно, вместе с последним журналом.
     */
    function combine() {
        const tasks = new Map()
        const jobs = new Map(session.jobs.map(j => [j.task, j]))
        const result = []
        for (const e of session.entries) {
            tasks.set(e.task, (tasks.get(e.task) || 0) + 1)
        }
        for (const entry of session.entries) {
            const job = jobs.get(entry.task)
            const duplicate = tasks.get(entry.task) > 1
            const match = job && (entry.profile === job.profile || (!job.profile && !duplicate))
            if (match) {
                jobs.delete(entry.task)
            }
            result.push(describe(entry, match ? job : null, duplicate))
        }
        for (const job of jobs.values()) {
            result.push(describe(null, job, tasks.has(job.task)))
        }
        return result.sort((a, b) => {
            if (a.history !== b.history) {
                return a.history ? 1 : -1
            }
            if (a.history) {
                return b.job.startedAt.localeCompare(a.job.startedAt)
            }
            return a.project.localeCompare(b.project) || a.profile.localeCompare(b.profile)
                || a.task.length - b.task.length || a.task.localeCompare(b.task)
        })
    }

    /**
     * Номер задачи не уникален между профилями. Для ручной песочницы
     * название задачи используем только при известном совпавшем профиле.
     */
    function describe(entry, job, ambiguous) {
        const source = entry || job
        const task = source.task
        const profile = source.profile || ""
        const pipeline = entry?.owner === "pipeline"
        const history = !entry && job.state !== "running"
        const match = t => t.task === task && (!profile || !t.profile || t.profile === profile)
        const state = pipeline ? session.pipeline.find(match) : null
        const known = catalog.tasks.find(t => t.id === task && (pipeline
            ? (!profile || !t.profile || t.profile === profile) : profile && profile === t.profile))
        const title = state?.title || known?.title || (pipeline ? labels.sandboxPipeline
            : history ? operation(job) : labels.sandboxManual)
        const status = pipeline ? state?.status || "unknown" : "manual"
        const project = projectTitle(profile)
        const running = job?.state === "running"
        const failed = job?.state === "failed" || entry?.feAlive === false
            || entry?.standAlive === false || status === "silent" || status === "stalled"
        const repos = (entry?.repos || []).map(r => [r.name, r.path, r.branch].join(" "))
        const words = ["#" + task, "t" + task, title, profile, project, entry?.slot, entry?.site, entry?.api,
            job?.actionLabel, job?.label].concat(repos)
        return {
            task,
            profile,
            project,
            title,
            entry,
            job,
            running,
            failed,
            status,
            state,
            ambiguous,
            pipeline,
            history,
            key: profile + "/" + task,
            words: words.join(" ").toLowerCase()
        }
    }

    /**
     * Фильтры владельца действуют независимо от состояния работы. Прогон
     * на стенде приёмки доступен и в работающих, и в ожидающих решения.
     */
    function accepts(row) {
        if (project && (row.profile || "?") !== project) {
            return false
        }
        if (!row.words.includes(search.trim().toLowerCase())) {
            return false
        }
        switch (filter) {
        case "running":
            return row.running || row.status === "running"
        case "error":
            return row.failed
        case "pipeline":
            return row.pipeline
        default:
            return !filter || filter === row.status
        }
    }

    function reset() {
        search = ""
        project = ""
        filter = ""
    }

    function operation(j) {
        return j.action === "up" ? labels.sandboxUp : j.action === "down" ? labels.sandboxDown
            : j.actionLabel || labels.sandboxRun
    }

    function step(j) {
        const label = j.label || operation(j)
        return j.total ? j.index + "/" + j.total + "  ·  " + label : label
    }

    /**
     * Отсутствие отдельной пробы сайта не означает, что он отвечает.
     * Общий ответ по портам используем только для самого стенда.
     */
    function availability(entry) {
        if (entry?.feAlive != null) {
            return entry.feAlive ? labels.sandboxSiteUp : labels.sandboxSiteDown
        }
        if (entry?.standAlive != null) {
            return entry.standAlive ? labels.sandboxAlive : labels.sandboxOffline
        }
        return labels.sandboxUnchecked
    }

    function gate(row) {
        return row.state?.gate === "gate_accept" ? labels.sandboxReview : labels.sandboxWaiting
    }

    /**
     * Подробности конвейера выводятся отдельно от проверки портов. В строке
     * приоритет у активного шага и явного сбоя, который требует внимания.
     */
    function statusText(row) {
        if (row.running) {
            return step(row.job)
        }
        if (row.job?.state === "failed") {
            return labels.sandboxFailed
        }
        if (row.history) {
            return labels.sandboxDone
        }
        if (row.entry?.feAlive === false || row.entry?.standAlive === false) {
            return availability(row.entry)
        }
        if (row.status === "manual") {
            return row.entry?.standAlive || row.entry?.feAlive ? labels.sandboxReady : labels.sandboxUnchecked
        }
        return pipelineText(row)
    }

    /**
     * В карточке состояние конвейера видно одновременно с результатом пробы
     * сайта. Сбой порта не должен скрыть этап работы или ожидание решения.
     */
    function pipelineText(row) {
        switch (row.status) {
        case "waiting":
            return gate(row)
        case "stalled":
            return labels.sandboxStalled
        case "silent":
            return labels.sandboxSilent
        case "running":
            return labels.working
        case "inactive":
            return labels.sandboxInactive
        default:
            return labels.sandboxUnknown
        }
    }

    /**
     * Цвет строки следует той же очерёдности, что и подпись. При отсутствии
     * пробы оставляем нейтральный цвет до первого ответа стенда.
     */
    function tone(row) {
        return row.running ? Skin.colors.accent : row.failed ? Skin.colors.warn
            : row.status === "waiting" ? Skin.colors.pending
            : ["unknown", "inactive"].includes(row.status) || row.entry?.standAlive == null && !row.history
            ? Skin.colors.muted : Skin.colors.ok
    }

    /**
     * В пределах суток достаточно двух значимых единиц. Неизвестная дата
     * и отметка из будущего не превращаются в нулевой возраст стенда.
     */
    function duration(ms) {
        if (!Number.isFinite(ms) || ms < 0) {
            return "—"
        }
        const unit = (value, label) => label.replace("{n}", Math.floor(value))
        const minutes = Math.floor(ms / 60000)
        if (minutes >= 1440) {
            return unit(minutes / 1440, labels.sandboxDays)
        }
        if (minutes >= 60) {
            const rest = minutes % 60
            return unit(minutes / 60, labels.sandboxHours) + (rest ? " " + unit(rest, labels.sandboxMin) : "")
        }
        const seconds = Math.floor(ms / 1000) % 60
        return minutes ? unit(minutes, labels.sandboxMin)
            + (minutes < 5 && seconds ? " " + unit(seconds, labels.sandboxSec) : "")
            : unit(seconds, labels.sandboxSec)
    }

    /**
     * После прогона журнал уже не знает дату подъёма. Знак приближения
     * отличает возраст записи реестра от подтверждённого времени создания.
     */
    function age(row) {
        const j = row.job
        const started = Date.parse(j?.startedAt || "")
        const exact = !row.entry || (row.entry.profileBinding === "verified" && !!row.profile
            && j?.action === "up" && j.state === "done" && j.profile === row.profile && started <= now)
        const ms = now - (exact ? started : Date.parse(row.entry.updatedAt))
        const text = duration(ms)
        return {
            label: !exact && text !== "—" ? "≈ " + text : text,
            old: ms >= 7 * 86400000,
            hint: text === "—" ? labels.sandboxAgeUnknown
                : exact ? labels.sandboxExact : labels.sandboxApproximate
        }
    }
}
