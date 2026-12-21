pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

ColumnLayout {
    id: extra
    required property var detail
    readonly property var labels: detail.labels
    readonly property var board: detail.board
    readonly property bool discussion: detail.tab === "comments"
    readonly property var report: detail.analysis
    readonly property bool inProgress: ["queued", "running"].includes(report?.state)
    readonly property string reportStatus: {
        switch (report?.state) {
        case "queued": return labels.boardQueued
        case "running": return labels.boardRunning
        case "failed":
        case "interrupted": return labels.boardFailed
        default: return report?.summary ? "" : labels.boardNoAnalysis
        }
    }

    function clearComment() {
        editor.text = ""
    }

    spacing: Skin.space.md
    RowLayout {
        visible: !!extra.detail.extraError
        Layout.fillWidth: true
        Layout.margins: Skin.space.md
        Caption {
            Layout.fillWidth: true
            wrapMode: Text.Wrap
            text: extra.detail.extraError ? extra.board.message(extra.detail.extraError) : ""
            color: Skin.colors.warn
        }
        DeskButton {
            enabled: !extra.detail.readonlyMode
            symbol: "refresh"
            flatStyle: true
            description: extra.labels.retry
            onClicked: extra.detail.loadTab(extra.detail.tab)
        }
    }

    ListView {
        id: list
        visible: extra.discussion
        objectName: "board-comments"
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumHeight: 0
        Layout.margins: Skin.space.xl
        model: extra.detail.comments || []
        spacing: Skin.space.lg
        boundsBehavior: Flickable.StopAtBounds
        clip: true
        ScrollBar.vertical: ScrollBar {}
        onCountChanged: Qt.callLater(positionViewAtEnd)
        delegate: ColumnLayout {
            id: post
            required property var modelData
            width: list.width - Skin.space.sm
            spacing: Skin.space.sm
            RowLayout {
                Layout.fillWidth: true
                Caption {
                    Layout.fillWidth: true
                    text: post.modelData.author || "—"
                    font.weight: Skin.text.strong
                }
                Caption {
                    text: post.modelData.time && Date.parse(post.modelData.time)
                        ? Format.date(post.modelData.time, true)
                            + "  " + Format.time(post.modelData.time) : ""
                    color: Skin.colors.muted
                    font.pixelSize: Skin.text.meta
                }
            }
            Caption {
                Layout.fillWidth: true
                text: post.modelData.text || "—"
                color: Skin.colors.soft
                wrapMode: Text.Wrap
                lineHeight: Skin.text.reading
                elide: Text.ElideNone
            }
        }
        StateMessage {
            anchors.centerIn: parent
            width: parent.width
            visible: !list.count && !extra.detail.extraError
            labels: extra.labels
            busy: extra.detail.waiting
            emptyText: extra.labels.boardNoComments
        }
    }

    MultilineInput {
        id: editor
        visible: extra.discussion && !extra.detail.readonlyMode
        Layout.fillWidth: true
        Layout.leftMargin: Skin.space.lg
        Layout.rightMargin: Skin.space.lg
        Layout.maximumHeight: extra.height / 3
        fieldName: "board-comment-text"
        label: extra.labels.boardComment
        enabled: extra.board.writer.pending?.kind !== "comment"
        Component.onCompleted: text = extra.board.drafts.get(extra.detail.uid) || ""
        onTextChanged: {
            if (extra.discussion && text) {
                extra.board.drafts.set(extra.detail.uid, text)
            } else if (extra.discussion) {
                extra.board.drafts.delete(extra.detail.uid)
            }
        }
    }
    DeskButton {
        objectName: "board-send-comment"
        visible: editor.visible
        Layout.alignment: Qt.AlignRight
        Layout.rightMargin: Skin.space.lg
        Layout.bottomMargin: Skin.space.md
        enabled: !!editor.text.trim() && extra.detail.writable && !extra.detail.waiting
        primary: true
        text: extra.labels.send
        onClicked: extra.board.act(extra.detail.task, "comment", {text: editor.text.trim()})
    }

    Flickable {
        visible: !extra.discussion
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumHeight: 0
        Layout.margins: Skin.space.xl
        boundsBehavior: Flickable.StopAtBounds
        contentHeight: body.implicitHeight
        clip: true
        ScrollBar.vertical: ScrollBar {}
        ColumnLayout {
            id: body
            width: parent.width
            spacing: Skin.space.lg
            Caption {
                visible: !extra.detail.extraError && (!!extra.reportStatus || extra.detail.waiting)
                Layout.fillWidth: true
                text: extra.detail.waiting ? extra.labels.loading : extra.reportStatus
                color: Skin.colors.muted
                wrapMode: Text.Wrap
            }
            Caption {
                visible: !!extra.report?.stale
                Layout.fillWidth: true
                text: extra.labels.boardStale
                color: Skin.colors.pending
                wrapMode: Text.Wrap
            }
            Caption {
                visible: !!extra.report?.summary
                Layout.fillWidth: true
                text: extra.report?.summary || ""
                lineHeight: Skin.text.reading
                wrapMode: Text.Wrap
                elide: Text.ElideNone
            }
            Repeater {
                model: [
                    {label: extra.labels.boardComplexity, value: extra.report?.complexity},
                    {label: extra.labels.boardRisk, value: extra.report?.risk},
                    {label: extra.labels.boardRoute, value: extra.report?.route}
                ]
                delegate: Caption {
                    required property var modelData
                    visible: !!modelData.value
                    Layout.fillWidth: true
                    text: modelData.label + "   " + (modelData.value || "")
                    color: Skin.colors.soft
                }
            }
            Caption {
                visible: !!extra.report?.questions?.length
                text: extra.labels.boardQuestions
                font.weight: Skin.text.strong
            }
            Repeater {
                model: extra.report?.questions || []
                delegate: Caption {
                    required property string modelData
                    Layout.fillWidth: true
                    text: modelData
                    wrapMode: Text.Wrap
                    elide: Text.ElideNone
                    color: Skin.colors.soft
                }
            }
            DeskButton {
                objectName: "board-analyze"
                visible: !extra.detail.readonlyMode && !extra.detail.extraError && !extra.inProgress
                enabled: !extra.detail.waiting && extra.detail.writable
                symbol: "spark"
                text: extra.report?.summary ? extra.labels.boardRepeatAnalysis : extra.labels.boardAnalyze
                onClicked: extra.board.ask(extra.detail.task, "analyze", text)
            }
        }
    }
}
