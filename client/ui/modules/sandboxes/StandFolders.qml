pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../state"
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
    property string lookupError: ""
    readonly property bool editable: !!row.profile && !row.ambiguous && !pane.session.failure

    spacing: Skin.space.xs
    visible: repos.length > 0
    onIdentityChanged: {
        expanded = Qt.binding(() => !code.compact)
        lookupError = ""
        if (catalog.busy) {
            catalog.reset()
        }
    }

    Channel {
        id: catalog
        reader: code.pane.desk.readers.sandboxRepos
    }
    Connections {
        target: code.pane.host
        function onLeaving() {
            catalog.reset()
        }
    }

    /**
     * Путь из профиля может вести в самостоятельный клон. До перехода
     * ищем ровно одно совпадение в каталоге, который выдаёт сам редактор.
     */
    function openWorkspace(path) {
        const project = row.profile
        lookupError = ""
        catalog.start({module: "editor", kind: "repos", project}, data => {
            if (!editable || !pane.mounted || row.profile !== project
                    || !repos.some(r => r.path === path)) {
                return
            }
            const matches = data.filter(r => r.trees.some(t => t.path === path))
            if (matches.length !== 1) {
                lookupError = matches.length ? "sandboxEditorAmbiguous" : "sandboxEditorUnavailable"
                return
            }
            pane.host.events.editorWorkspace(project, matches[0].key, path, data)
        }, reason => {
            lookupError = reason
        })
    }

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
            enabled: !!code.repos[0]?.path && !catalog.busy
            onClicked: code.openWorkspace(code.repos[0].path)
        }
    }
    Notice {
        objectName: "sandbox-editor-notice"
        Layout.fillWidth: true
        visible: !!code.lookupError
        message: code.labels[code.lookupError] || code.labels.invalid || ""
        closeLabel: code.labels.close
        onDismiss: code.lookupError = ""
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
                enabled: !!folder.modelData.path && !catalog.busy
                onClicked: code.openWorkspace(folder.modelData.path)
            }
            CopyValue {
                objectName: "sandbox-copy-path-" + folder.index
                pane: code.pane
                value: folder.modelData.path
            }
        }
    }
}
