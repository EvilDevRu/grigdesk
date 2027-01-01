import QtQuick
import "../theme"

// Общие имена этапов и состояний для очереди, шапки окна и доски.
// Для короткой отметки достаточно сводки, чтение графа не требуется.
QtObject {
    required property var labels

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

    function icon(group) {
        return group === "running" ? "underway" : group === "waiting" ? "person"
            : group === "stopped" ? "stop" : "finished"
    }

    // Цвет обозначает группу очереди, даже если на экране вместо
    // общего статуса помещается более точное название этапа.
    function tone(name) {
        return name === "running" ? live : name === "waiting" ? Skin.colors.pending
            : name === "stopped" ? Skin.colors.warn : name === "finished" ? Skin.colors.ok
            : Skin.colors.accent
    }

    // В группу остановленных попадает и неподтверждённая остановка.
    // Пока её исход неизвестен, не обещаем паузу в карточке и очереди.
    function stateText(row) {
        return row?.readOnly ? labels.pipeReadOnly
            : row?.state === "unconfirmed" ? labels.pipeStopUnconfirmed
            : row?.silent ? labels.pipeSilent : states[row?.state] || ""
    }

    function stageText(row) {
        return steps[row.stage] || row.stage || ""
    }

    // На работающей задаче важен текущий шаг. Для паузы и ожидания
    // первична причина остановки, этап остаётся в подробной подписи.
    function summary(row) {
        if (!row) {
            return null
        }

        const state = stateText(row)
        const stage = stageText(row)

        return {
            shortText: row.state === "running" && !row.silent && stage ? stage : state,
            detail: [state, stage].filter(Boolean).join(" · "),
            ink: tone(row.group)
        }
    }
}
