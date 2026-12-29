import QtQuick
import "../../components/route"
import "../../services"

RouteStyle {
    id: style

    property var catalog: null
    readonly property RunnerLabels words: RunnerLabels { labels: style.labels }
    property double now: Date.now()
    readonly property var names: ({
        all: labels.pipeAll,
        waiting: labels.pipeWaiting,
        running: labels.working,
        stopped: labels.pipeStops,
        finished: labels.pipeFinished
    })
    readonly property var documents: ({
        plan: labels.pipePlan,
        recon: labels.pipeRecon,
        report: labels.pipeReport,
        review: labels.pipeReview,
        audit: labels.pipeAudit,
        ship: labels.pipeShip,
        diag: labels.pipeDiagnosis
    })
    readonly property var tabs: ({
        result: labels.pipeResult,
        changes: labels.pipeChanges,
        journal: labels.pipeJournal,
        arbiter: labels.pipeArbiter,
        runners: labels.pipeRunners
    })

    function icon(group) {
        return group === "running" ? "underway" : group === "waiting" ? "person"
            : group === "stopped" ? "stop" : "finished"
    }

    // У начавшегося этапа показываем модель и скорость одной попытки.
    // Сохранённый выбор для следующего запуска не меняет подпись текущего.
    function stageModel(node) {
        const id = runner(node)
        if (node.kind !== "agent" || !id) {
            return null
        }

        const run = node.runner
        const planned = node.status === "pending" && !run.actual && !run.model
        const policy = planned ? run.models?.[id] : null
        const model = run.model || policy?.label || policy?.exact
        const family = policy?.family && policy.family !== "default" ? policy.family : ""
        const version = family && policy.version !== "latest" ? policy.version : ""
        const fallback = planned ? [family, version].filter(Boolean).join(" ") || labels.defaults
            : labels.pipeNoInfo
        const speed = planned ? policy?.speed : run.speed
        // В демокаталоге идентификатор исполнителя совпадает с его подписью.
        const entry = model && (catalog?.chatModel(id, model) || catalog?.chatModel(provider(id), model))

        return {
            name: entry?.name || model || fallback,
            boost: speed === "fast" || speed === "ultrafast" ? words.speed(speed) : ""
        }
    }

    // У демо номер хранится десятичным суффиксом. У серверной
    // попытки оставляем последние знаки идентификатора без округления.
    function attempt(value) {
        if (!value) {
            return ""
        }
        const id = /^a_0{26}[0-9]{6}$/.test(value) ? Number(value.slice(-6)) : value.slice(-6)
        return labels.pipeAttempt.replace("{id}", id)
    }

    // Короткое время отражает фактическую измеренную длительность.
    // Отсутствие телеметрии не заменяем нулём или временем ожидания.
    function duration(seconds) {
        if (seconds == null || !Number.isFinite(seconds) || seconds < 0) {
            return ""
        }
        if (seconds >= 86400) {
            return labels.pipeDays.replace("{n}", Math.floor(seconds / 86400))
        }
        if (seconds >= 3600) {
            return labels.pipeHours.replace("{h}", Math.floor(seconds / 3600))
                .replace("{m}", Math.floor(seconds % 3600 / 60))
        }
        return seconds >= 60 ? labels.pipeMinutes.replace("{n}", Math.floor(seconds / 60))
            : labels.pipeSeconds.replace("{n}", Math.floor(seconds))
    }

    // Время ожидания решения не входит в работу этапов. Пока идёт
    // запуск, сервер передаёт его начало отдельно от завершённых запусков.
    function work(timing) {
        if (!timing || !Number.isFinite(timing.workSec) || timing.workSec < 0) {
            return ""
        }

        const live = timing.runningSinceMs > 0 ? Math.max(0, (now - timing.runningSinceMs) / 1000) : 0
        return (timing.approximate ? "≈ " : "") + duration(Math.floor(timing.workSec + live))
    }

    function since(row) {
        const stamp = Date.parse(row.since.replace(" ", "T"))
        const value = Number.isFinite(stamp) ? stamp : row.updated
        return value ? duration(Math.max(0, (now - value) / 1000)) : ""
    }

    property Timer clock: Timer {
        interval: 15000
        repeat: true
        running: true
        onTriggered: style.now = Date.now()
    }
}
