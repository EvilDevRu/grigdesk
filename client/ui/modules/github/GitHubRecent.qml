pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

ColumnLayout {
    id: feed

    required property GitHubState stateModel
    readonly property var labels: stateModel.labels
    readonly property bool empty: !stateModel.recent.length
    readonly property bool waiting: empty && stateModel.listing
    readonly property bool failed: !!stateModel.listFailure
    readonly property bool unavailable: !stateModel.inbox || !stateModel.intakeKnown
    readonly property bool incomplete: failed || unavailable || stateModel.partial

    objectName: "github-recent"
    spacing: 0

    // Пустая страница неполной выборки ничего не говорит об очереди.
    // Причина недоступности приёма остаётся рядом с действиями в шапке.
    function emptyText() {
        if (unavailable) {
            return labels.tgInboxUnavailable
        }
        if (waiting || failed || stateModel.partial) {
            return waiting ? labels.loading : failed ? labels.githubListFailed : labels.githubListLimited
        }
        if (stateModel.active && !stateModel.ruleReady) {
            return labels.githubNeedsRule
        }
        if (stateModel.active) {
            return labels.githubEmptyLive
        }
        return stateModel.paused ? labels.githubEmptyPaused : labels.githubEmptyOff
    }

    RowLayout {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        Layout.topMargin: Skin.space.xs
        Layout.bottomMargin: Skin.space.panel
        spacing: Skin.space.md

        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: feed.labels.githubRecent
            font.pixelSize: Skin.text.panelTitle
            font.weight: Skin.text.strong
            wrapMode: Text.Wrap
        }
        Badge {
            objectName: "github-count"
            visible: !feed.empty && !feed.incomplete
            labelText: feed.labels.githubReviewCount.replace("{count}", feed.stateModel.reviewCount)
            tone: feed.stateModel.reviewCount ? Skin.colors.accent : Skin.colors.muted
        }
    }
    Separator {
        Layout.fillWidth: true
    }

    ColumnLayout {
        visible: feed.empty
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        Layout.topMargin: Skin.space.gutter
        Layout.bottomMargin: Skin.space.gutter
        spacing: Skin.space.md

        Glyph {
            Layout.alignment: Qt.AlignHCenter
            name: feed.incomplete ? "alert" : "inbox"
            ink: feed.incomplete ? Skin.colors.pending : Skin.colors.muted
            size: Skin.sizes.button
        }
        Caption {
            visible: !feed.waiting && !feed.incomplete
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            font.weight: Skin.text.strong
            font.pixelSize: Skin.text.brand
            text: feed.labels.githubFirstIssue
            horizontalAlignment: Text.AlignHCenter
            wrapMode: Text.Wrap
        }
        Caption {
            objectName: "github-empty"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.leftMargin: Skin.space.xl
            Layout.rightMargin: Skin.space.xl
            color: Skin.colors.muted
            text: feed.emptyText()
            horizontalAlignment: Text.AlignHCenter
            wrapMode: Text.Wrap
            elide: Text.ElideNone
        }
    }

    Repeater {
        model: SnapshotModel {
            rows: feed.stateModel.recent
            keyFor: row => row.ref
        }

        delegate: AbstractButton {
            id: issue
            required property int index
            required property var rowData

            readonly property bool pending: rowData.remaining > 0
            readonly property double stamp: rowData.lastAt * 1000
            readonly property string date: stamp > 0 ? Format.date(stamp) + "  " + Format.time(stamp) : ""
            readonly property string decision: pending ? feed.labels.tgReview : feed.labels.tgReviewed
            readonly property color ink: pending ? Skin.colors.ok : Skin.colors.muted

            objectName: "github-issue-" + index
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            implicitHeight: Math.max(Skin.sizes.row, contentItem.implicitHeight + 2 * Skin.space.panel)
            leftPadding: Skin.space.md
            rightPadding: Skin.space.md
            hoverEnabled: true
            Accessible.name: [rowData.title, rowData.source, decision, date].join(" · ")
            onClicked: feed.stateModel.openInbox(rowData.ref)

            background: ActionSurface {
                control: issue
                Separator {
                    anchors.bottom: parent.bottom
                    width: parent.width
                }
            }

            contentItem: RowLayout {
                spacing: Skin.space.lg
                Glyph {
                    name: "circle"
                    size: Skin.sizes.iconTitle
                    ink: issue.ink
                    Dot {
                        visible: issue.pending
                        anchors.centerIn: parent
                        width: Skin.space.sm
                        height: width
                        color: issue.ink
                    }
                    Glyph {
                        visible: !issue.pending
                        anchors.centerIn: parent
                        name: "check"
                        size: Skin.sizes.iconArrow
                        ink: issue.ink
                    }
                }
                ColumnLayout {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    spacing: Skin.space.xs

                    Caption {
                        objectName: "github-title-" + issue.index
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        text: issue.rowData.title
                        font.pixelSize: Skin.text.label
                        font.weight: Skin.text.medium
                        color: issue.hovered ? Skin.colors.accent : Skin.colors.ink
                        wrapMode: Text.Wrap
                        maximumLineCount: 2
                    }
                    Caption {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        text: [issue.rowData.source, issue.date].filter(Boolean).join("   ·   ")
                        font.pixelSize: Skin.text.caption
                        color: Skin.colors.muted
                    }
                }
                Caption {
                    visible: feed.width >= Skin.limits.conversation
                    text: issue.decision
                    color: issue.ink
                    font.pixelSize: Skin.text.caption
                }
                Glyph {
                    name: "right"
                    size: Skin.sizes.iconSmall
                    ink: issue.hovered ? Skin.colors.accent : Skin.colors.muted
                }
            }
        }
    }

    Caption {
        visible: !feed.empty && feed.stateModel.partial
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        Layout.topMargin: Skin.space.lg
        text: feed.labels.githubListLimited
        color: Skin.colors.pending
        wrapMode: Text.Wrap
    }

    RowLayout {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        Layout.topMargin: Skin.space.xl
        spacing: Skin.space.md

        Glyph {
            name: "info"
            ink: Skin.colors.muted
            size: Skin.sizes.iconSmall
        }
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: feed.labels.githubScope
            color: Skin.colors.muted
            font.pixelSize: Skin.text.caption
            wrapMode: Text.Wrap
            elide: Text.ElideNone
        }
    }
}
