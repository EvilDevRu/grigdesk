import QtQuick
import "../../services"
import "../../theme"

// Одинаковые фигуры и исполнители у определения маршрута и его прогона.
// До запуска цвет различает роли, после запуска он обозначает состояние.
RunStatus {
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

    function failed(status) {
        return ["fail", "skipbad", "stall", "failed"].includes(status)
    }

    // У паузы и отказа разные последствия. В ленте этапов и на полной
    // схеме показываем один и тот же знак, даже если подпись скрыта.
    function outcomeIcon(status) {
        return status === "done" ? "check" : status === "paused" ? "pause" : failed(status) ? "close" : ""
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
            : node.kind === "code" ? "terminal" : ["scout", "repro"].includes(node.id) ? "search"
            : node.id === "plan" ? "file" : node.id === "review" ? "review"
            : node.id === "diagnose" ? "inspect" : node.id === "browser" ? "browser"
            : node.id === "ship" ? "commit" : "code"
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

    function roleTone(node) {
        return node.kind === "human" ? Skin.colors.pending : node.kind === "code"
            ? Skin.colors.ok : Skin.colors.accent
    }
}
