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
    readonly property var git: session.git
    readonly property var labels: session.labels
    readonly property bool working: group === "work"
    readonly property bool historical: group === "commits"
    readonly property bool active: git.review?.path === file.path && git.review?.group === group

    objectName: "editor-change-" + group + "-" + file.path
    height: Skin.sizes.shortRow
    padding: Skin.space.sm
    Accessible.name: file.path
    ToolTip.visible: hovered
    ToolTip.text: Format.tooltip([file.oldPath, file.path].filter(Boolean).join(" → "))
    ToolTip.delay: Skin.motion.hint
    background: ActionSurface {
        control: entry
        selected: entry.active
    }
    onClicked: {
        const args = {path: file.path, group}
        if (historical) {
            args.base = git.detail.range.base
            args.to = git.detail.range.to
        }
        git.viewer.show(args)
    }
    contentItem: RowLayout {
        spacing: Skin.space.sm
        FileBadge { path: entry.file.path }
        ColumnLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.micro
            Caption {
                Layout.fillWidth: true
                text: entry.file.path.split("/").pop()
                color: entry.active ? Skin.colors.accent : Skin.colors.ink
            }
            Caption {
                Layout.fillWidth: true
                text: entry.file.status === "U" ? entry.labels.editorConflict
                    : entry.file.path.split("/").slice(0, -1).join("/")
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
            text: entry.file.status
            color: text === "A" ? Skin.colors.ok : text === "M" ? Skin.colors.accents[1] : Skin.colors.warn
            font.pixelSize: Skin.text.meta
            font.weight: Skin.text.strong
        }
        DeskButton {
            objectName: "editor-index-" + entry.group + "-" + entry.file.path
            visible: !entry.historical
            enabled: !entry.session.writing
            flatStyle: true
            symbol: entry.working ? "plus" : "minus"
            description: entry.working ? entry.labels.editorStage : entry.labels.editorUnstage
            onClicked: entry.git.stage(entry.file.path, entry.group)
        }
    }
}
