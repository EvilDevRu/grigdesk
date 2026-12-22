import QtQuick
import "../../theme"

QtObject {
    id: style

    required property var labels
    property double now: Date.now()
    readonly property color live: Skin.colors.accents[1]
    readonly property var names: ({
        all: labels.pipeAll,
        waiting: labels.pipeWaiting,
        running: labels.working,
        stopped: labels.pipeStops,
        finished: labels.pipeFinished
    })
    readonly property var states: ({
        waiting: labels.pipeWait,
        completed: labels.pipeCompleted,
        abandoned: labels.pipeAbandoned,
        recovered: labels.pipeAbandoned,
        "human-rewind": labels.pipeAbandoned,
        held: labels.pipeHeld,
        preparing: labels.pipePreparing,
        paused: labels.pipePaused,
        question: labels.pipeQuestion,
        answered: labels.pipeRecorded,
        archived: labels.pipeReadOnly,
        stopped: labels.pipeStopped,
        stopping: labels.pipeStopping,
        running: labels.working,
        analysis: labels.pipeAnalysis
    })
    readonly property var steps: ({
        SCOUT: labels.pipeScout,
        PLAN: labels.pipePlan,
        IMPLEMENT: labels.pipeImplementation,
        BUILD: labels.pipeBuild,
        TESTS: labels.pipeTests,
        REVIEW: labels.pipeReview,
        SHIP: labels.pipeShip,
        GATE_PLAN: labels.pipePlanGate,
        GATE_ACCEPT: labels.pipeAcceptGate,
        GATE_CAUSE: labels.pipeCauseGate,
        DIAGNOSE: labels.pipeDiagnosis,
        AUDIT: labels.pipeAudit
    })
    readonly property var statuses: ({
        done: labels.pipePassed,
        skipped: labels.pipeSkipped,
        skip: labels.pipeSkipped,
        idle: labels.pipeNoInfo,
        pending: labels.pipePending,
        fail: labels.pipeFailed,
        skipbad: labels.pipeFailed,
        stall: labels.pipeStopped,
        wait: labels.pipeWait,
        premature: labels.pipeGateMoved,
        run: labels.working,
        paused: labels.pipePaused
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

    function tone(name) {
        return name === "running" ? live : name === "waiting" ? Skin.colors.pending
            : name === "stopped" ? Skin.colors.warn : name === "finished" ? Skin.colors.ok
            : Skin.colors.accent
    }

    function icon(group) {
        return group === "running" ? "underway" : group === "waiting" ? "person"
            : group === "stopped" ? "stop" : "finished"
    }

    function failed(status) {
        return ["fail", "skipbad", "stall", "failed", "paused"].includes(status)
    }

    // Одинаковая палитра применяется к меткам очереди и вершинам
    // маршрута. Пропущенный узел остаётся отличим от пройденного.
    function stepTone(status) {
        if (failed(status)) {
            return Skin.colors.warn
        }
        if (status === "run" || status === "running") {
            return live
        }
        if (["wait", "waiting", "premature"].includes(status)) {
            return Skin.colors.pending
        }
        return status === "done" ? Skin.colors.ok : Skin.colors.muted
    }

    function symbol(node) {
        return node.kind === "human" ? "person" : node.id === "sandbox" ? "sandboxes"
            : node.kind === "code" ? "terminal" : node.id === "scout" ? "search"
            : node.id === "plan" ? "file" : node.id === "review" ? "review"
            : node.id === "ship" ? "branch" : "code"
    }

    function provider(id) {
        return id ? id.charAt(0).toUpperCase() + id.slice(1) : ""
    }

    function runner(node) {
        return node?.runner?.actual || node?.runner?.primary || ""
    }

    function executor(node) {
        return node?.kind === "human" ? labels.pipeYou : node?.kind === "code"
            ? labels.pipeCommand : provider(runner(node)) || labels.agent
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
