import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

ItemDelegate {
    id: entry
    required property var session
    required property string group
    required property var file
    required property bool tree
    required property real indent
    required property bool marked
    required property string kind
    readonly property var git: session.git
    readonly property var labels: session.labels
    readonly property bool active: git.review?.path === file.path && git.review?.group === group

    objectName: "editor-change-" + kind + "-" + file.path
    height: tree && file.status !== "U" ? Skin.sizes.button : Skin.sizes.shortRow
    padding: tree ? 0 : Skin.space.sm
    leftPadding: !tree ? Skin.space.sm : indent + Skin.space.xs
        + (width >= Skin.sizes.navigatorWidth ? Skin.sizes.iconArrow + Skin.space.xs : 0)
    Accessible.name: file.path
    ToolTip.visible: hovered
    ToolTip.text: Format.tooltip([file.oldPath, file.path].filter(Boolean).join(" → "))
    ToolTip.delay: Skin.motion.hint
    background: ActionSurface {
        control: entry
        selected: entry.active || entry.marked
    }
    contentItem: RowLayout {
        spacing: entry.tree ? Skin.space.xs : Skin.space.sm
        FileBadge {
            visible: !entry.marked
            path: entry.file.path
        }
        Glyph {
            visible: entry.marked
            name: "check"
            ink: Skin.colors.accent
            size: Skin.sizes.iconSmall
        }
        ColumnLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.micro
            Caption {
                Layout.fillWidth: true
                text: entry.file.path.split("/").pop()
                elide: entry.tree ? Text.ElideMiddle : Text.ElideRight
                color: entry.active ? Skin.colors.accent : Skin.colors.ink
            }
            Caption {
                Layout.fillWidth: true
                text: entry.file.status === "U" ? entry.labels.editorConflict
                    : entry.tree ? "" : entry.file.path.split("/").slice(0, -1).join("/")
                visible: !!text
                elide: Text.ElideLeft
                font.pixelSize: Skin.text.meta
                color: entry.file.status === "U" ? Skin.colors.warn : Skin.colors.muted
            }
        }
        Caption {
            visible: entry.file.add > 0
            text: "+" + entry.file.add
            font.pixelSize: Skin.text.meta
            color: Skin.colors.ok
        }
        Caption {
            visible: entry.file.del > 0
            text: "−" + entry.file.del
            font.pixelSize: Skin.text.meta
            color: Skin.colors.warn
        }
        Caption {
            text: entry.kind === "untracked" ? "?" : entry.file.status
            color: text === "A" || text === "?" ? Skin.colors.ok
                : text === "M" ? Skin.colors.accents[1] : Skin.colors.warn
            font.pixelSize: Skin.text.meta
            font.weight: Skin.text.strong
        }
    }
}
