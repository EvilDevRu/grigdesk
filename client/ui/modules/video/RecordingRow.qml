pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: row
    required property var session
    required property int index
    required property var modelData
    readonly property var labels: session.labels
    readonly property var queue: session.queue
    readonly property bool current: queue.processing && queue.current === index

    implicitHeight: Math.max(Skin.sizes.taskRow, content.implicitHeight + Skin.space.xl)
    color: Skin.colors.side
    radius: Skin.radius.card
    border.width: Skin.sizes.border
    border.color: current ? Skin.colors.accent : Skin.colors.line

    RowLayout {
        id: content
        anchors.fill: parent
        anchors.margins: Skin.space.lg
        spacing: Skin.space.md

        Rectangle {
            visible: row.width > Skin.limits.form || !row.queue.editable
            Layout.preferredWidth: Skin.sizes.field
            Layout.preferredHeight: Skin.sizes.field
            radius: Skin.radius.badge
            color: Skin.colors.active
            Glyph {
                anchors.centerIn: parent
                name: row.modelData.done ? "check" : "videoFile"
                size: Skin.sizes.iconTitle
                ink: row.modelData.done ? Skin.colors.ok : Skin.colors.accent
            }
        }
        ColumnLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.xs
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: row.modelData.name
                font.pixelSize: Skin.text.label
                font.weight: Skin.text.strong
            }
            Caption {
                Layout.fillWidth: true
                color: Skin.colors.muted
                text: (row.modelData.seconds ? row.session.clock.time(row.modelData.seconds) + "  ·  " : "")
                    + row.session.size(row.modelData.bytes)
            }
            ProgressTrack {
                visible: row.current && row.queue.fraction > 0
                Layout.fillWidth: true
                value: row.queue.fraction
            }
        }
        Caption {
            visible: row.modelData.offset !== undefined || row.current
            color: Skin.colors.soft
            text: row.current ? (row.queue.fraction ? Math.floor(row.queue.fraction * 100) + "%" : "…")
                : row.session.clock.time(row.modelData.offset)
        }
        Repeater {
            model: row.queue.editable ? [-1, 1, 0] : []
            DeskButton {
                required property int modelData
                Layout.preferredWidth: implicitHeight
                visible: !modelData || row.queue.parts.length > 1
                flatStyle: true
                enabled: !modelData || (row.index + modelData >= 0
                    && row.index + modelData < row.queue.parts.length)
                symbol: modelData === -1 ? "up" : modelData ? "down" : "close"
                description: modelData === -1 ? row.labels.moveUp
                    : modelData ? row.labels.moveDown : row.labels.removeFile
                onClicked: row.queue.change(row.index, modelData)
            }
        }
    }
}
