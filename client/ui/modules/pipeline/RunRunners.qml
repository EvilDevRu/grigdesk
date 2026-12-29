pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

RunScroll {
    id: runnersPage
    objectName: "pipeline-runners"
    readonly property var editor: feed.editor
    readonly property var runner: feed.node?.runner
    readonly property var attempts: runner?.attempts || []
    readonly property var actual: editor.outdated ? null : editor.options?.actual
    readonly property bool agent: feed.node?.kind === "agent"
    readonly property bool split: width >= Skin.limits.pipelineResult
    readonly property var dialog: confirm.visible ? confirm : null
    readonly property RunnerLabels words: RunnerLabels { labels: runnersPage.labels }

    verticalInset: pane.condensed ? Skin.space.md : inset

    function name(id) {
        return ProviderMarks.items.find(mark => mark.id === id)?.name || fmt.provider(id)
    }

    // Подпись из каталога читается только для его исполнителя.
    // Служебное значение модели остаётся неизменным при отправке.
    function describe(field, value) {
        if (field === "model") {
            return editor.models.find(item => item.id === value || item.aliases?.includes(value))?.label
                || value || labels.defaults
        }
        if (field === "speed") {
            return value ? words.speed(value) : labels.defaults
        }
        return value ? words.effort(value) : labels.pipeRunnerUnset
    }

    function summary(item) {
        const model = item.primary === editor.provider ? describe("model", item.model) : item.model
        return [name(item.primary || item.provider), model, describe("effort", item.effort),
            item.speed ? words.speed(item.speed) : ""].filter(Boolean).join(" · ")
    }

    // Подтверждение нельзя перенести на другую эпоху обновлением SSE.
    // Сравниваем и запись, и снимок карточки до отправки команды.
    function confirmRestart() {
        const before = editor.options
        const revision = feed.revision
        const hint = [feed.node.label, summary(before.effective), labels.pipeRunnerRestartHint].join("\n\n")
        confirm.ask(labels.pipeRunnerRestartQuestion, hint, labels.pipeRunnerRestartAction, () => {
            if (editor.options?.nextId === before.nextId && feed.revision === revision) {
                editor.save("restart")
            } else {
                panel.notify(labels.pipeRunnerChanged, true)
            }
        })
    }

    Confirmation {
        id: confirm
        labels: runnersPage.labels
    }
    RunText {
        visible: !runnersPage.agent
        text: runnersPage.labels.pipeRunnerSelect
        heading: true
    }
    Repeater {
        model: runnersPage.agent ? [] : runnersPage.feed.agents
        DeskButton {
            required property var modelData
            objectName: "pipeline-runner-stage-" + modelData.id
            width: parent.width
            text: [modelData.label, runnersPage.fmt.executor(modelData),
                runnersPage.fmt.statuses[modelData.status]].filter(Boolean).join(" · ")
            alignLeft: true
            symbol: runnersPage.editor.closed ? "history" : "settings"
            onClicked: runnersPage.feed.choose(modelData.id, true)
        }
    }
    RowLayout {
        width: parent.width
        visible: runnersPage.agent && (!runnersPage.pane.condensed
            || runnersPage.pane.tiny && runnersPage.pane.small)
        spacing: Skin.space.lg
        RunText {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            heading: true
            text: runnersPage.feed.node?.label || ""
        }
        RunText {
            Layout.maximumWidth: parent.width * 0.48
            compact: true
            color: runnersPage.fmt.stepTone(runnersPage.feed.node?.status)
            text: runnersPage.fmt.statuses[runnersPage.feed.node?.status] || ""
        }
    }
    GridLayout {
        width: parent.width
        visible: runnersPage.agent
        columns: runnersPage.split ? 3 : 1
        columnSpacing: Skin.space.section
        rowSpacing: Skin.space.xl

        RunnerControls {
            page: runnersPage
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.preferredWidth: runnersPage.width * 0.6
            Layout.alignment: Qt.AlignTop
        }
        Separator {
            vertical: runnersPage.split
            Layout.fillHeight: runnersPage.split
            Layout.fillWidth: !runnersPage.split
        }
        Column {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.preferredWidth: runnersPage.width * 0.36
            Layout.alignment: Qt.AlignTop
            spacing: Skin.space.md

            RunText {
                heading: true
                text: runnersPage.actual ? runnersPage.labels.pipeRunnerCurrent
                    : runnersPage.labels.pipeRunDetails
            }
            RunFact {
                label: runnersPage.labels.pipePrimary
                value: runnersPage.name(runnersPage.runner?.primary)
            }
            RunFact {
                label: runnersPage.labels.pipeActual
                value: runnersPage.name(runnersPage.actual?.provider || runnersPage.runner?.actual)
                tone: Skin.colors.accent
            }
            RunFact {
                objectName: "pipeline-runner-actual-model"
                label: runnersPage.labels.pipeModel
                value: runnersPage.actual?.model || runnersPage.runner?.model || ""
                multiline: true
            }
            RunFact {
                label: runnersPage.labels.effort
                value: runnersPage.actual ? runnersPage.describe("effort", runnersPage.actual.effort) : ""
            }
            RunFact {
                label: runnersPage.labels.pipeRunnerRequested
                value: runnersPage.actual?.speed ? runnersPage.words.speed(runnersPage.actual.speed) : ""
                multiline: true
            }
            RunText {
                visible: !!runnersPage.actual?.speedWarning
                text: runnersPage.labels.pipeRunnerFallback
                compact: true
                color: Skin.colors.pending
            }
            RunFact {
                label: runnersPage.labels.pipeChain
                value: (runnersPage.runner?.chain || []).map(id => runnersPage.name(id)).join(" → ")
                multiline: true
            }
            RunFact {
                label: runnersPage.labels.pipeSwitch
                value: runnersPage.runner?.switched && runnersPage.runner?.reason || ""
                multiline: true
            }
            Separator {
                width: parent.width
            }
            RunText {
                heading: true
                text: runnersPage.labels.pipeAttempts
            }
            RunText {
                visible: !runnersPage.attempts.length
                text: runnersPage.labels.pipeNoAttempts
                color: Skin.colors.muted
            }
            Repeater {
                model: runnersPage.attempts
                Column {
                    required property var modelData
                    width: parent.width
                    spacing: Skin.space.xs
                    RunText {
                        heading: true
                        compact: true
                        text: [runnersPage.name(parent.modelData.runner), parent.modelData.model,
                            parent.modelData.effort != null && runnersPage.describe("effort",
                                parent.modelData.effort)]
                            .filter(Boolean).join(" · ")
                    }
                    RunText {
                        compact: true
                        visible: !!text
                        text: [parent.modelData.result, parent.modelData.reason,
                            parent.modelData.rc == null ? "" : "RC " + parent.modelData.rc]
                            .filter(Boolean).join(" · ")
                    }
                }
            }
        }
    }
}
