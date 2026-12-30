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
    readonly property var stageNode: feed.card?.nodes.find(item => item.id === (doc?.node || stall?.node))
    readonly property string stageName: stageNode?.label || doc?.node || feed.current?.label || ""
    readonly property string hint: pane.reviewStatus || pane.reviewPending
        ? "" : stall?.hint || (!stall?.detail ? stall?.comment : "") || ""
    readonly property var review: fmt.reviewText(stall, doc, hint)
    readonly property string issue: fmt.stopTitle(stall)
    readonly property string context: [stall?.owner === "environment"
        && !issue.startsWith(labels.pipeEnvironment) && labels.pipeEnvironment,
        fmt.stopTime(stall, true)].filter(Boolean).join("   ·   ")
    readonly property string visit: JSON.stringify([feed.revision, feed.history, stageName])
    property bool expanded: false

    inset: pane.readingInset
    verticalInset: pane.condensed ? Skin.space.xl : Skin.space.gutter + Skin.space.md
    contentSpacing: pane.condensed ? Skin.space.xl : Skin.space.gutter

    onVisitChanged: {
        expanded = false
        contentY = 0
    }

    function author(id) {
        return id === "human" ? labels.pipeYou : id === "arbiter" ? labels.pipeArbiter
            : id === "node" ? stageName : labels.pipeline
    }

    ReadProblem {
        panel: page.panel
        channel: page.feed.conversation
        onAgain: page.feed.loadDiscussion()
    }
    Column {
        width: parent.width
        spacing: page.pane.condensed ? Skin.space.sm : Skin.space.md

        GridLayout {
            width: parent.width
            columns: page.pane.small ? 1 : 2
            columnSpacing: Skin.space.lg
            rowSpacing: Skin.space.xs

            RowLayout {
                Layout.fillWidth: page.pane.small || !page.context
                Layout.minimumWidth: 0
                spacing: Skin.space.sm
                Glyph {
                    name: page.feed.history ? "history" : "alert"
                    size: Skin.sizes.iconSmall
                    ink: page.feed.history ? Skin.colors.muted : Skin.colors.warn
                }
                Caption {
                    Layout.minimumWidth: 0
                    Layout.fillWidth: true
                    text: page.stageName
                    wrapMode: Text.Wrap
                    color: page.feed.history ? Skin.colors.muted : Skin.colors.warn
                    font.pixelSize: Skin.text.label
                }
            }
            Caption {
                visible: !!page.context
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: page.pane.small ? page.context : "·   " + page.context
                color: Skin.colors.muted
                wrapMode: Text.Wrap
                font.pixelSize: Skin.text.label
            }
        }
        RunText {
            objectName: "pipeline-issue-title"
            heading: true
            font.pixelSize: page.pane.condensed ? Skin.text.pageTitle : Skin.text.resourceValue
            text: page.feed.history ? page.labels.pipePrevious
                : page.issue || page.labels.pipeStopped
        }
        RunText {
            objectName: "pipeline-issue-hint"
            visible: !!text
            text: page.hint
            font.pixelSize: page.pane.condensed ? Skin.text.label : Skin.text.compactTitle
        }
        RunRetry {
            pane: page.pane
        }
        DeskButton {
            objectName: "pipeline-technical"
            visible: !!page.review.evidence
            text: page.labels.pipeTechnical + (page.review.count > 1 ? "  " + page.review.count : "")
            symbol: page.expanded ? "arrow" : "right"
            leftPadding: 0
            iconSize: Skin.sizes.iconDetail
            flatStyle: true
            Accessible.checkable: true
            Accessible.checked: page.expanded
            onClicked: page.expanded = !page.expanded
        }
        Rectangle {
            visible: page.expanded && !!page.review.evidence
            width: parent.width
            implicitHeight: details.implicitHeight + 2 * Skin.space.panel
            color: Skin.colors.side
            radius: Skin.radius.card
            Column {
                id: details
                anchors.centerIn: parent
                width: parent.width - Skin.space.panel * 2
                spacing: Skin.space.md

                RunText {
                    objectName: "pipeline-evidence"
                    font.family: Skin.text.mono
                    compact: true
                    text: page.review.evidence
                }
                DeskButton {
                    text: page.labels.pipeJournal
                    symbol: "history"
                    flatStyle: true
                    ink: Skin.colors.accent
                    onClicked: page.feed.show("journal")
                }
            }
        }
    }

    ReviewCard {
        pane: page.pane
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
    Column {
        width: parent.width
        visible: !!page.review.messages.length || page.pane.discuss
        spacing: Skin.space.md
        RowLayout {
            width: parent.width
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: page.labels.pipeDiscussHistory
                font.weight: Skin.text.strong
                font.pixelSize: page.pane.small ? Skin.text.compactTitle : Skin.text.panelTitle
            }
            DeskButton {
                objectName: "pipeline-discuss"
                visible: page.pane.discuss && page.pane.actions.main !== "discuss"
                text: page.labels.pipeAsk
                description: page.labels.pipeDiscuss
                symbol: "chat"
                flatStyle: true
                ink: Skin.colors.accent
                onClicked: page.panel.ask("discuss")
            }
        }
        Separator {
            width: parent.width
        }
        Repeater {
            model: page.review.messages
            RowLayout {
                id: message
                required property var modelData
                readonly property string author: modelData.author
                readonly property color tone: author === "arbiter" ? Skin.colors.accent : Skin.colors.muted
                width: parent.width
                spacing: Skin.space.lg

                Rectangle {
                    Layout.alignment: Qt.AlignTop
                    Layout.topMargin: Skin.space.md
                    implicitWidth: Skin.sizes.avatarRow
                    implicitHeight: width
                    radius: width / 2
                    color: Qt.alpha(message.tone, 0.13)
                    Glyph {
                        anchors.centerIn: parent
                        name: message.author === "arbiter" ? "scales" : message.author === "human"
                            ? "person" : message.author === "node" ? "terminal" : "info"
                        size: Skin.sizes.iconSmall
                        ink: message.tone
                    }
                }
                Column {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    Layout.topMargin: Skin.space.lg
                    spacing: Skin.space.xs
                    RunText {
                        font.pixelSize: Skin.text.label
                        heading: true
                        text: page.author(message.author)
                    }
                    RunText {
                        text: message.modelData.text
                        font.pixelSize: page.pane.small ? Skin.text.label : Skin.text.brand
                    }
                }
            }
        }
        RunText {
            text: page.labels.pipePartial
            visible: page.doc?.hasMore || false
            color: Skin.colors.muted
        }
    }
}
