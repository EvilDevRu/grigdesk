pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

AbstractButton {
    id: row

    required property int index
    required property var modelData
    required property var labels
    required property string language
    required property bool compact
    required property int nameWidth

    readonly property bool selected: ListView.isCurrentItem
    readonly property bool multiple: modelData.copies > 1
    readonly property var tree: modelData.tree
    readonly property string title: modelData.primary ? modelData.key
        : (modelData.nested ? "" : modelData.key + " / ") + (tree.name || tree.path)

    signal toggle()
    signal preview()

    objectName: "editor-scope-row-" + modelData.key + "-" + tree.path
    Accessible.name: [title, tree.branch, tree.path, modelData.opened ? labels.editorScopeCurrent : ""]
        .filter(Boolean).join(" · ")
    ToolTip.visible: hovered && (name.truncated || branch.truncated)
    ToolTip.text: Format.tooltip(Accessible.name)
    ToolTip.delay: Skin.motion.hint
    background: ActionSurface {
        control: row
        selected: row.selected
        border.width: selected || focused ? Skin.sizes.border : 0
        border.color: focused ? Skin.colors.accent : Qt.alpha(Skin.colors.accent, 0.24)
    }

    // Пока указатель движется к кнопке копирования, путь остаётся прежним.
    // Выбор стрелками имеет приоритет над уже запланированным наведением.
    MouseArea {
        anchors.fill: parent
        acceptedButtons: Qt.NoButton
        hoverEnabled: !Skin.touch
        onPositionChanged: {
            if (!row.selected) {
                delay.previous = row.ListView.view.currentIndex
                delay.restart()
            }
        }
        onExited: delay.stop()
        Timer {
            id: delay
            property int previous: -1
            interval: Skin.motion.search / 2
            onTriggered: {
                if (previous === row.ListView.view.currentIndex) {
                    row.preview()
                }
            }
        }
    }

    contentItem: RowLayout {
        spacing: Skin.space.md
        GridLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            columns: row.compact ? 1 : 2
            columnSpacing: Skin.space.md
            rowSpacing: Skin.space.micro
            RowLayout {
                Layout.fillWidth: row.compact
                Layout.preferredWidth: row.compact ? -1 : row.nameWidth
                Layout.minimumWidth: 0
                spacing: Skin.space.md
                Glyph {
                    visible: row.modelData.nested
                    pathData: "M12 0v7q0 5 5 5h7"
                    ink: Skin.colors.muted
                    opacity: 0.55
                }
                Glyph {
                    name: row.modelData.primary ? "repository" : "folder"
                    ink: row.selected ? Skin.colors.accent : Skin.colors.muted
                }
                Caption {
                    id: name
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: row.title
                    font.pixelSize: Skin.text.label
                    font.weight: row.selected ? Skin.text.strong : Skin.text.regular
                    elide: Text.ElideMiddle
                }
            }
            RowLayout {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Layout.leftMargin: row.compact && row.modelData.nested ? Skin.sizes.icon + Skin.space.md : 0
                spacing: Skin.space.md
                Glyph {
                    objectName: "editor-scope-branch"
                    name: "branch"
                    ink: row.tree.branch ? Skin.colors.ok : Skin.colors.muted
                }
                Caption {
                    id: branch
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: row.tree.branch || "—"
                    font.family: Skin.text.mono
                    font.pixelSize: row.compact ? Skin.text.caption : Skin.text.body
                    color: row.tree.branch ? Skin.colors.ok : Skin.colors.muted
                    elide: Text.ElideMiddle
                }
            }
        }
        RowLayout {
            Layout.preferredWidth: row.compact && !row.multiple
                ? Skin.sizes.icon : Skin.sizes.editorScopeAction
            spacing: Skin.space.xs
            Item { Layout.fillWidth: true }
            Glyph {
                visible: row.modelData.opened
                name: "check"
                ink: Skin.colors.accent
            }
            Caption {
                visible: row.modelData.opened && !row.multiple && !row.compact
                text: row.labels.editorScopeCurrent
                font.pixelSize: Skin.text.caption
                color: Skin.colors.accent
            }
            DeskButton {
                id: copies
                objectName: row.multiple ? "editor-scope-toggle-" + row.modelData.key : ""
                visible: row.multiple
                implicitHeight: Skin.touch ? Skin.sizes.button : Skin.sizes.button - Skin.space.md
                dropdown: true
                dropdownOpen: row.modelData.expanded
                leftPadding: Skin.space.md
                font.pixelSize: Skin.text.caption
                text: Format.plural(row.language, row.modelData.copies, row.labels.editorScopeOne,
                    row.labels.editorScopeFew, row.labels.editorScopeMany)
                description: (dropdownOpen ? row.labels.editorScopeCollapse : row.labels.editorScopeExpand)
                    .replace("{repo}", () => row.modelData.key)
                background: ActionSurface {
                    control: copies
                    idle: Qt.alpha(Skin.colors.muted, 0.1)
                    border.width: Skin.sizes.border
                    border.color: focused ? Skin.colors.accent : Qt.alpha(Skin.colors.muted, 0.2)
                }
                onClicked: row.toggle()
            }
            Glyph {
                visible: row.selected && !row.multiple && !row.modelData.opened && !Skin.touch
                name: "enter"
                ink: Skin.colors.accent
            }
        }
    }
}
