pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

AbstractButton {
    id: row
    required property var session
    required property var modelData
    required property bool narrow
    readonly property var clock: session.clock
    readonly property bool active: clock.index === modelData.number - 1
    readonly property int linked: active ? session.linked(modelData) : -1
    objectName: "videoCue" + modelData.number
    height: body.implicitHeight + topPadding + bottomPadding
    leftPadding: narrow ? Skin.space.sm : Skin.space.lg
    rightPadding: leftPadding
    topPadding: narrow ? Skin.space.sm : Skin.space.row
    bottomPadding: topPadding
    Accessible.name: clock.time(modelData.start) + " " + modelData.text
    onClicked: clock.seek(modelData.start)

    background: ActionSurface {
        control: row
        selected: row.active
        Rectangle {
            visible: row.active
            y: Skin.space.sm
            width: Skin.sizes.mark
            height: parent.height - y * 2
            color: Skin.colors.accent
            radius: Skin.radius.mark
        }
    }

    contentItem: RowLayout {
        id: body
        spacing: Skin.space.md
        Caption {
            Layout.alignment: Qt.AlignTop
            Layout.preferredWidth: Math.max(implicitWidth, Skin.sizes.videoTime - Skin.space.md)
            Layout.topMargin: Skin.space.micro
            text: row.clock.time(row.modelData.start)
            color: row.active ? Skin.colors.accent : Skin.colors.muted
            font.weight: row.active ? Skin.text.strong : Skin.text.regular
            font.pixelSize: Skin.text.caption
        }
        ColumnLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.xs
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: row.modelData.text
                font.pixelSize: row.narrow ? Skin.text.body : Skin.text.label
                wrapMode: Text.Wrap
                lineHeight: Skin.text.reading
                color: row.active ? Skin.colors.ink : Skin.colors.soft
            }
            RowLayout {
                visible: row.active
                Layout.fillWidth: true
                DeskButton {
                    objectName: row.active ? "videoCueTask" : ""
                    Layout.minimumWidth: 0
                    enabled: row.session.queue.ready && !row.session.target.writing
                    flatStyle: true
                    ink: Skin.colors.accent
                    labelWeight: Skin.text.strong
                    leftPadding: 0
                    rightPadding: 0
                    symbol: row.linked >= 0 ? "task" : "plus"
                    text: row.linked >= 0 ? row.session.labels.videoDraft : row.session.labels.videoFromCue
                    onClicked: row.linked >= 0
                        ? row.session.select(row.linked) : row.session.add(row.modelData)
                }
                Item { Layout.fillWidth: true }
                DeskButton {
                    flatStyle: true
                    symbol: "copy"
                    description: row.session.labels.copy
                    iconSize: Skin.sizes.iconDetail
                    onClicked: row.session.readers.videoFiles.copy(row.modelData.text)
                }
            }
        }
    }
}
