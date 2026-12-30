pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: card

    required property var pane
    readonly property var labels: pane.labels
    readonly property var feed: pane.feed
    readonly property var doc: pane.discussion
    readonly property var actions: pane.actions
    readonly property var proposal: pane.proposal
    readonly property var destination: pane.destination
    readonly property var command: pane.targets.find(item => item.canRetryUnchanged
        && item.executorKind === "command" && item.node === doc?.node)
    readonly property bool reviewing: pane.busy && !feed.history
    readonly property bool inlineButtons: actions.inlineReview && !!actions.main && !reviewing
    readonly property string title: reviewing ? doc?.state === "applying"
        ? labels.pipeApplying : labels.pipeAnalyzing : proposal ? labels.pipeProposed : labels.pipeArbiter
    readonly property int inset: pane.condensed ? Skin.space.panel : Skin.space.section

    width: parent.width
    implicitHeight: body.implicitHeight + 2 * inset
    visible: !!doc && (reviewing || !!proposal || !!doc.result?.summary || !!problem.text
        || inlineButtons || pane.apply && !!command)
    color: Qt.alpha(Skin.colors.accent, 0.085)
    radius: Skin.radius.card

    Column {
        id: body
        width: Math.max(0, card.width - 2 * card.inset)
        anchors.centerIn: parent
        spacing: Skin.space.md

        GridLayout {
            width: parent.width
            columns: card.pane.small ? 1 : 2
            columnSpacing: Skin.space.xl
            rowSpacing: Skin.space.md

            RowLayout {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                spacing: Skin.space.lg
                Glyph {
                    Layout.alignment: Qt.AlignTop
                    Layout.topMargin: Skin.space.micro
                    name: "scales"
                    size: card.reviewing ? Skin.sizes.iconAction : Skin.sizes.icon
                    ink: Skin.colors.accent
                }
                Column {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    spacing: Skin.space.xs
                    RunText {
                        id: heading
                        objectName: "pipeline-review-title"
                        text: card.title
                        heading: card.reviewing
                        font.pixelSize: card.reviewing && !card.pane.small
                            ? Skin.text.title : Skin.text.label
                        color: card.reviewing ? Skin.colors.ink : Skin.colors.accent
                        Glyph {
                            id: dots
                            visible: card.reviewing && card.feed.verified && !card.feed.conversation.error
                                && heading.lineCount === 1 && x + width <= heading.width
                            x: heading.paintedWidth + Skin.space.md
                            anchors.verticalCenter: parent.verticalCenter
                            name: "more"
                            ink: Skin.colors.accent
                            SequentialAnimation on opacity {
                                running: dots.visible && Skin.motion.speed > 0
                                loops: Animation.Infinite
                                NumberAnimation {
                                    from: 1
                                    to: 0.4
                                    duration: Skin.motion.pulse
                                }
                                NumberAnimation {
                                    from: 0.4
                                    to: 1
                                    duration: Skin.motion.pulse
                                }
                            }
                        }
                    }
                    RunText {
                        visible: card.reviewing
                        color: Skin.colors.soft
                        compact: true
                        text: card.labels.pipeReviewWait
                    }
                }
            }
            DeskButton {
                objectName: "pipeline-stop-arbiter"
                Layout.alignment: card.pane.small ? Qt.AlignLeft : Qt.AlignRight
                visible: card.feed.canStopArbiter
                text: card.labels.pipeStopArbiter
                symbol: "stop"
                iconSize: Skin.sizes.iconDetail
                onClicked: card.pane.panel.ask("stopArbiter")
            }
        }
        RunText {
            id: problem
            objectName: "pipeline-review-problem"
            visible: !!text
            color: Skin.colors.warn
            text: card.doc?.state === "interrupted" ? card.doc.lastError === "cancelled"
                ? card.labels.pipeReviewStopped : card.doc.lastError === "bad_model_reply"
                ? card.pane.reviewScheduled ? card.labels.pipePreviousInvalidReview
                    : card.labels.pipeInvalidReview : card.labels.pipeInterrupted
                : card.doc?.lastOutcome === "resume_failed" ? card.labels.pipeSavedPaused
                : card.doc?.capabilities.status !== "supported" ? card.doc?.capabilities.message || "" : ""
        }
        RunText {
            visible: !!text
            text: card.doc?.result?.summary || ""
        }
        Choice {
            width: parent.width
            visible: card.pane.proposals.length > 1
            items: card.pane.proposals
            label: card.labels.pipeProposed
            value: card.proposal?.id || ""
            onPicked: id => card.feed.proposalId = id
        }
        RunText {
            heading: true
            visible: !!text && card.pane.proposals.length === 1 && text !== card.doc?.result?.summary
            text: card.proposal?.label || ""
            font.pixelSize: card.pane.small ? Skin.text.compactTitle : Skin.text.panelTitle
        }
        RunText {
            visible: !!text
            text: card.proposal?.explanation || ""
        }
        RunText {
            visible: !!text
            text: card.proposal?.expectedResult || ""
            color: Skin.colors.muted
            compact: true
        }
        RunFact {
            label: card.labels.pipeDestination
            value: card.destination?.label || ""
            tone: Skin.colors.accent
            multiline: true
        }
        RunFact {
            label: card.labels.pipeRecalculate
            value: (card.destination?.resetLabels || card.destination?.resetNodes || []).join(", ")
            multiline: true
        }
        Flow {
            width: parent.width
            visible: card.inlineButtons || card.pane.apply && !!card.command
            spacing: Skin.space.md
            topPadding: Skin.space.sm

            Repeater {
                model: card.inlineButtons ? [card.actions.main, card.actions.secondary].filter(Boolean) : []
                DeskButton {
                    required property string modelData
                    required property int index
                    objectName: "pipeline-action-" + modelData
                    enabled: card.actions.enabledFor(modelData)
                    text: modelData === "apply" ? card.labels.pipeReviewApply : card.actions.verbs[modelData]
                    primary: index === 0
                    flatStyle: !primary
                    font.pixelSize: Skin.text.label
                    onClicked: card.actions.invoke(modelData)
                }
            }
            DeskButton {
                objectName: "pipeline-retry"
                visible: card.pane.apply && !!card.command
                text: card.labels.pipeRepeat
                symbol: "refresh"
                flatStyle: true
                onClicked: card.pane.panel.ask("retry", {target: card.command})
            }
        }
    }
}
