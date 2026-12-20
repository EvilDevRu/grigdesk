pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

ColumnLayout {
    id: code
    required property var pane
    required property var row
    readonly property var labels: pane.labels
    readonly property var repos: row.entry?.repos || []
    readonly property bool compact: width < Skin.limits.sandboxDetails
    readonly property string identity: row.key
    property bool expanded: !compact
    readonly property bool editable: !!row.profile && !row.ambiguous && !pane.session.failure

    spacing: Skin.space.xs
    visible: repos.length > 0
    onIdentityChanged: expanded = Qt.binding(() => !code.compact)

    RowLayout {
        Layout.fillWidth: true
        spacing: Skin.space.md
        Disclosure {
            objectName: "sandbox-folders"
            text: code.labels.sandboxFolders
            expanded: code.expanded
            onClicked: code.expanded = !code.expanded
        }
        DeskButton {
            objectName: "sandbox-editor"
            visible: !code.compact && code.editable && code.repos.length === 1
            text: code.labels.sandboxEditor
            symbol: "code"
            flatStyle: true
            ink: Skin.colors.accent
            enabled: !!code.repos[0]?.path
            onClicked: code.pane.host.events.editorWorkspace(code.row.profile, code.repos[0].path)
        }
    }
    Repeater {
        model: code.expanded ? code.repos : []
        delegate: RowLayout {
            id: folder
            required property var modelData
            required property int index
            Layout.fillWidth: true
            Layout.leftMargin: code.compact ? 0 : Skin.space.section
            spacing: Skin.space.sm
            GridLayout {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                columns: code.compact ? 2 : 3
                columnSpacing: Skin.space.lg
                rowSpacing: Skin.space.xs
                RowLayout {
                    Layout.minimumWidth: 0
                    Layout.preferredWidth: code.compact ? code.width * 0.3 : code.width * 0.14
                    spacing: Skin.space.sm
                    Glyph {
                        size: Skin.sizes.iconSmall
                        name: "folder"
                        ink: Skin.colors.muted
                    }
                    Caption {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        text: folder.modelData.name
                    }
                }
                RowLayout {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    Layout.preferredWidth: code.width * 0.29
                    spacing: Skin.space.xs
                    Glyph {
                        visible: !!folder.modelData.branch
                        size: Skin.sizes.iconDetail
                        name: "branch"
                        ink: Skin.colors.accent
                    }
                    Caption {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        color: Skin.colors.soft
                        font.family: Skin.text.mono
                        font.pixelSize: Skin.text.caption
                        text: folder.modelData.branch
                        elide: Text.ElideMiddle
                    }
                }
                Caption {
                    Layout.columnSpan: code.compact ? 2 : 1
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    Layout.preferredWidth: code.width * 0.38
                    font.family: Skin.text.mono
                    font.pixelSize: Skin.text.caption
                    color: Skin.colors.muted
                    text: folder.modelData.path
                    elide: Text.ElideMiddle
                    ToolTip.visible: hover.hovered
                    ToolTip.delay: Skin.motion.hint
                    ToolTip.text: Format.tooltip(text)
                    HoverHandler {
                        id: hover
                    }
                }
            }
            DeskButton {
                objectName: "sandbox-editor-" + folder.index
                visible: code.editable && (code.compact || code.repos.length > 1)
                symbol: "code"
                flatStyle: true
                ink: Skin.colors.accent
                description: code.labels.sandboxEditor + " · " + folder.modelData.name
                enabled: !!folder.modelData.path
                onClicked: code.pane.host.events.editorWorkspace(code.row.profile, folder.modelData.path)
            }
            CopyValue {
                objectName: "sandbox-copy-path-" + folder.index
                pane: code.pane
                value: folder.modelData.path
            }
        }
    }
}
