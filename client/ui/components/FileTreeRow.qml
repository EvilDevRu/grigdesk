import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../services"
import "../theme"

ItemDelegate {
    id: item
    required property var entry
    property string mark: ""
    property bool chosen: false
    property bool repository: false
    property real indent: Math.min(entry.depth * Skin.space.xl, width / 2)
    readonly property color ink: chosen ? Skin.colors.accent
        : repository ? Skin.colors.ink
        : entry.dir ? Skin.colors.soft
        : mark === "M" ? Skin.colors.accents[1] : mark ? Skin.colors.ok : Skin.colors.soft

    height: Skin.sizes.fileRow
    leftPadding: Skin.space.xs + indent
    rightPadding: Skin.space.md
    topPadding: 0
    bottomPadding: 0
    Accessible.name: entry.path
    ToolTip.visible: hovered
    ToolTip.text: Format.tooltip(entry.path)
    ToolTip.delay: Skin.motion.hint
    background: ActionSurface {
        control: item
        selected: item.chosen
    }
    contentItem: RowLayout {
        spacing: Skin.space.sm
        Glyph {
            name: item.entry.open ? "arrow" : "right"
            size: Skin.sizes.iconArrow
            opacity: item.entry.dir ? 1 : 0
            ink: Skin.colors.muted
        }
        Glyph {
            visible: item.entry.dir
            Layout.preferredWidth: Skin.space.section
            name: item.repository ? "repository" : item.entry.open ? "opened" : "folder"
            size: Skin.sizes.iconSmall
            ink: Skin.colors.muted
        }
        FileBadge {
            visible: !item.entry.dir
            path: item.entry.path
        }
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            font.weight: item.chosen || item.repository ? Skin.text.strong : Skin.text.regular
            text: item.entry.name
            color: item.ink
        }
        Caption {
            text: item.mark
            visible: !!text
            font.pixelSize: Skin.text.meta
            color: item.entry.dir ? Skin.colors.muted
                : item.mark === "M" ? Skin.colors.accents[1] : Skin.colors.ok
            font.weight: Skin.text.strong
        }
    }
}
