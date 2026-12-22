pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

RunScroll {
    id: page
    objectName: "pipeline-arbiter"
    readonly property var doc: feed.discussion
    readonly property var stall: feed.history ? null : feed.card?.stall
    readonly property var proposal: pane.proposal
    readonly property var destination: pane.destination
    readonly property var command: pane.targets.find(item => item.canRetryUnchanged
        && item.executorKind === "command" && item.node === doc?.node)
    readonly property bool split: width >= Skin.limits.pipelineResult

    function author(id) {
        return id === "human" ? labels.pipeYou : id === "arbiter" ? labels.pipeArbiter
            : id === "node" ? doc?.node : labels.pipeline
    }

    ReadProblem {
        panel: page.panel
        channel: page.feed.conversation
        onAgain: page.feed.loadDiscussion()
    }
    GridLayout {
        width: parent.width
        columns: page.split ? 3 : 1
        columnSpacing: Skin.space.section
        rowSpacing: Skin.space.lg
        Column {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.alignment: Qt.AlignTop
            Layout.preferredWidth: page.width * 0.49
            spacing: Skin.space.lg

            RunText {
                heading: true
                color: page.pane.small ? Skin.colors.warn : Skin.colors.ink
                text: page.stall?.title || page.labels.pipePrevious
            }
            RunText {
                visible: !!text
                text: page.stall?.hint || page.stall?.comment || ""
            }
            Rectangle {
                visible: !!evidence.text
                width: parent.width
                implicitHeight: evidence.implicitHeight + 2 * Skin.space.panel
                color: Skin.colors.side
                border.color: Skin.colors.line
                radius: Skin.radius.card
                RunText {
                    id: evidence
                    anchors.centerIn: parent
                    width: parent.width - Skin.space.panel * 2
                    font.family: Skin.text.mono
                    compact: true
                    text: page.stall?.detail || page.stall?.comment || ""
                }
            }
            RunText {
                visible: !!text
                text: page.doc?.result?.technicalDetails || ""
                compact: true
            }
            DeskButton {
                text: page.labels.pipeJournal
                symbol: "history"
                flatStyle: true
                ink: Skin.colors.accent
                onClicked: page.feed.show("journal")
            }
        }
        Separator {
            vertical: page.split
            Layout.fillHeight: page.split
            Layout.fillWidth: !page.split
        }
        Column {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.alignment: Qt.AlignTop
            Layout.preferredWidth: page.width * 0.45
            spacing: Skin.space.lg

            RowLayout {
                width: parent.width
                spacing: Skin.space.md
                Glyph {
                    name: "spark"
                    ink: Skin.colors.accent
                }
                RunText {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    heading: true
                    text: page.pane.busy ? page.doc?.state === "applying"
                        ? page.labels.pipeApplying : page.labels.pipeAnalysis
                        : page.proposal ? page.labels.pipeProposed : page.labels.pipeArbiter
                }
            }
            RunText {
                visible: !!text
                text: page.doc?.result?.summary || ""
            }
            RunText {
                visible: !!text
                color: Skin.colors.warn
                text: page.doc?.state === "interrupted" ? page.labels.pipeInterrupted
                    : page.doc?.lastOutcome === "resume_failed" ? page.labels.pipeSavedPaused
                    : page.doc?.capabilities.status !== "supported"
                        ? page.doc?.capabilities.message || "" : ""
            }
            Choice {
                width: parent.width
                visible: page.pane.proposals.length > 1
                items: page.pane.proposals
                label: page.labels.pipeProposed
                value: page.proposal?.id || ""
                onPicked: id => page.feed.proposalId = id
            }
            RunText {
                visible: !!text
                text: page.proposal?.explanation || ""
            }
            RunText {
                visible: !!text
                text: page.proposal?.expectedResult || ""
                color: Skin.colors.muted
                compact: true
            }
            Separator {
                width: parent.width
                visible: !!page.destination
            }
            RunFact {
                label: page.labels.pipeDestination
                value: page.destination?.label || ""
                tone: Skin.colors.accent
                multiline: true
            }
            RunFact {
                label: page.labels.pipeRecalculate
                value: (page.destination?.resetLabels || page.destination?.resetNodes || []).join(", ")
                multiline: true
            }
            Flow {
                width: parent.width
                spacing: Skin.space.sm
                DeskButton {
                    objectName: "pipeline-discuss"
                    visible: page.pane.discuss
                    text: page.labels.pipeDiscuss
                    symbol: "chat"
                    flatStyle: true
                    ink: Skin.colors.accent
                    onClicked: page.panel.ask("discuss")
                }
                DeskButton {
                    objectName: "pipeline-retry"
                    visible: page.pane.apply && !!page.command
                    text: page.labels.pipeRepeat
                    symbol: "refresh"
                    flatStyle: true
                    onClicked: page.panel.ask("retry", {target: page.command})
                }
            }
        }
    }
    Repeater {
        model: page.doc?.result?.questions || []
        Column {
            id: question
            required property var modelData
            width: parent.width
            spacing: Skin.space.sm
            RunText {
                heading: true
                text: question.modelData.text
            }
            Flow {
                width: parent.width
                spacing: Skin.space.md
                visible: page.pane.discuss
                Repeater {
                    model: question.modelData.options
                    DeskButton {
                        required property var modelData
                        width: Math.min(implicitWidth, question.width)
                        text: modelData.label
                        onClicked: page.panel.ask("discuss", {
                            question: question.modelData,
                            option: modelData
                        })
                    }
                }
                DeskButton {
                    text: page.labels.pipeAnswerText
                    symbol: "edit"
                    onClicked: page.panel.ask("discuss", {question: question.modelData})
                }
            }
        }
    }
    RunText {
        visible: !!page.doc?.messages?.length
        text: page.labels.pipeDiscussHistory
        heading: true
    }
    Repeater {
        model: page.doc?.messages || []
        Column {
            id: message
            required property var modelData
            width: parent.width
            spacing: Skin.space.sm
            RunText {
                compact: true
                heading: true
                color: Skin.colors.accent
                text: page.author(message.modelData.author)
            }
            RunText {
                text: message.modelData.text
            }
        }
    }
    RunText {
        text: page.labels.pipePartial
        visible: page.doc?.hasMore || false
        color: Skin.colors.muted
    }
}
