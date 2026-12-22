pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

AbstractButton {
    id: line
    required property var entry
    property bool selected: false
    property bool showRepo: false
    readonly property int total: entry.add + entry.del
    readonly property string path: (showRepo && entry.repo ? entry.repo + " / " : "") + entry.path

    implicitHeight: Skin.sizes.taskFooter
    Accessible.name: path
    Accessible.checked: selected
    ToolTip.visible: hovered && name.truncated
    ToolTip.text: Format.tooltip(path)
    ToolTip.delay: Skin.motion.hint
    leftPadding: Skin.space.xs
    rightPadding: Skin.space.xs
    background: ActionSurface {
        control: line
        selected: line.selected
        Separator {
            width: parent.width
            visible: !line.selected
        }
    }
    contentItem: RowLayout {
        spacing: Skin.space.md
        Glyph {
            name: "file"
            size: Skin.sizes.iconDetail
            ink: line.selected ? Skin.colors.accent : Skin.colors.muted
        }
        Caption {
            id: name
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: line.path
            elide: Text.ElideMiddle
            color: line.selected ? Skin.colors.accent : Skin.colors.soft
        }
        Caption {
            text: "+" + line.entry.add
            color: Skin.colors.ok
            font.pixelSize: Skin.text.caption
        }
        Caption {
            text: "−" + line.entry.del
            color: line.entry.del ? Skin.colors.warn : Skin.colors.muted
            font.pixelSize: Skin.text.caption
        }
        Row {
            spacing: Skin.space.micro
            visible: line.width >= Skin.limits.minimum
            Repeater {
                model: 5
                Rectangle {
                    required property int index
                    width: Skin.sizes.dot
                    height: width
                    radius: Skin.radius.underline
                    color: !line.total ? Skin.colors.line
                        : index < Math.round(5 * line.entry.add / line.total)
                        ? Skin.colors.ok : Skin.colors.warn
                    opacity: 0.82
                }
            }
        }
    }
}
