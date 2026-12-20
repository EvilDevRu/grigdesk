import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ItemDelegate {
    id: tile
    required property var row
    required property var view
    required property bool selected
    readonly property var age: view.age(row)
    readonly property var entry: row.entry
    readonly property color tone: view.tone(row)
    readonly property string status: view.statusText(row)
    readonly property string slotText: entry?.slot == null ? ""
        : view.labels.sandboxSlot.replace("{n}", entry.slot)
    readonly property string port: entry?.site ? ":" + entry.fePort : entry?.api ? ":" + entry.apiPort : ""

    height: Skin.sizes.row + Skin.space.micro
    horizontalPadding: Skin.space.lg
    verticalPadding: Skin.space.md
    Accessible.name: "#" + row.task + " " + row.title + " · " + status + " · " + age.label
    ToolTip.visible: hovered
    ToolTip.delay: Skin.motion.hint
    ToolTip.text: age.hint

    background: ActionSurface {
        control: tile
        selected: tile.selected
        Rectangle {
            visible: tile.selected
            color: Skin.colors.accent
            width: Skin.sizes.mark
            radius: Skin.radius.mark
            height: parent.height - Skin.space.xl
            anchors.verticalCenter: parent.verticalCenter
        }
        ProgressTrack {
            anchors.bottom: parent.bottom
            anchors.horizontalCenter: parent.horizontalCenter
            width: parent.width - Skin.space.section
            height: Skin.sizes.mark
            visible: tile.row.running && !!tile.row.job.total
            value: visible ? tile.row.job.index / tile.row.job.total : 0
        }
    }

    contentItem: ColumnLayout {
        spacing: Skin.space.micro
        RowLayout {
            spacing: Skin.space.md
            Caption {
                Layout.maximumWidth: tile.availableWidth * 0.44
                text: "#" + tile.row.task
                color: tile.selected ? Skin.colors.accent : Skin.colors.muted
                elide: Text.ElideMiddle
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: tile.row.title
                font.weight: tile.selected ? Skin.text.strong : Skin.text.regular
                font.pixelSize: Skin.text.label
            }
            Glyph {
                visible: tile.age.old
                name: "clock"
                ink: Skin.colors.pending
                size: Skin.sizes.iconDetail
            }
            Caption {
                text: tile.age.label
                font.pixelSize: Skin.text.caption
                color: tile.age.old ? Skin.colors.pending : Skin.colors.muted
            }
        }
        RowLayout {
            spacing: Skin.space.sm
            Dot {
                color: tile.tone
            }
            Caption {
                Layout.minimumWidth: 0
                Layout.maximumWidth: tile.availableWidth * (tile.row.running ? 0.84 : 0.58)
                text: tile.status
                color: tile.tone
                font.pixelSize: Skin.text.caption
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Layout.leftMargin: Skin.space.xs
                visible: !tile.row.running
                text: tile.row.history ? tile.row.project
                    : [tile.slotText, tile.port].filter(Boolean).join("   ·   ")
                color: Skin.colors.muted
                font.pixelSize: Skin.text.caption
            }
            Item {
                Layout.fillWidth: true
                visible: tile.row.running
            }
            Glyph {
                name: tile.row.pipeline ? "pipeline" : "person"
                size: Skin.sizes.iconDetail
                ink: Skin.colors.muted
            }
        }
    }
}
