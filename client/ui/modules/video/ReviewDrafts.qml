pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: pane
    required property var session
    readonly property var labels: session.labels
    readonly property var clock: session.clock
    readonly property int linked: session.linked(clock.current)
    spacing: Skin.space.md

    RowLayout {
        Layout.fillWidth: true
        spacing: Skin.space.sm
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: pane.labels.videoDrafts
            font.pixelSize: Skin.text.title
            font.weight: Skin.text.strong
        }
        DeskButton {
            visible: !!action.count || action.suggest
            flatStyle: true
            symbol: "plus"
            description: pane.labels.videoNewDraft
            enabled: !pane.session.target.writing
            onClicked: pane.session.add(null)
        }
        DraftAction {
            id: action
            Layout.maximumWidth: pane.width * 0.56
            session: pane.session
        }
    }
    RowLayout {
        Layout.fillWidth: true
        visible: !!pane.session.planError || pane.session.truncated
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            wrapMode: Text.Wrap
            text: pane.session.planError ? pane.session.message(pane.session.planError)
                : pane.labels.videoTruncated
            color: Skin.colors.pending
        }
        DeskButton {
            symbol: "refresh"
            flatStyle: true
            text: pane.labels.videoAgain
            visible: !!pane.session.modelName
            enabled: !pane.session.planning && !pane.session.target.writing
            onClicked: pane.session.plan()
        }
    }

    ListView {
        id: rows
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumHeight: 0
        model: pane.session.drafts
        clip: true
        currentIndex: pane.linked
        ScrollBar.vertical: ScrollBar {}
        delegate: AbstractButton {
            id: row
            required property var modelData
            required property int index
            readonly property bool selected: index === pane.linked
            objectName: "videoReviewDraft" + index
            width: rows.width
            height: Skin.sizes.videoDraft
            leftPadding: Skin.space.lg
            rightPadding: Skin.space.lg
            Accessible.name: modelData.title
            onClicked: pane.session.select(index)
            background: ActionSurface {
                control: row
                selected: row.selected
            }
            contentItem: RowLayout {
                spacing: Skin.space.xl
                DeskButton {
                    objectName: "videoMark" + row.index
                    visible: row.modelData.at >= 0
                    symbol: "play"
                    iconSize: Skin.sizes.iconArrow
                    implicitHeight: Skin.sizes.smallSwatch
                    text: pane.clock.time(row.modelData.at)
                    labelWeight: Skin.text.strong
                    selected: row.selected
                    onClicked: pane.session.review(row.modelData.at)
                }
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: row.modelData.title || pane.labels.videoNewDraft
                    font.pixelSize: Skin.text.label
                    color: row.selected ? Skin.colors.ink : Skin.colors.soft
                    font.weight: row.selected ? Skin.text.strong : Skin.text.regular
                }
                Glyph {
                    name: row.modelData.created ? "check" : "right"
                    size: Skin.sizes.iconSmall
                    ink: row.modelData.created ? Skin.colors.ok
                        : row.selected ? Skin.colors.accent : Skin.colors.muted
                }
            }
        }
    }
}
