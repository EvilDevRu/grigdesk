import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Rectangle {
    id: bar
    required property var session
    readonly property var surface: session.surface
    readonly property var labels: session.labels
    readonly property var current: session.files.current
    readonly property var project: session.desk.catalog.project(session.project)
    readonly property string title: project?.title || session.project
    readonly property bool small: width < Skin.limits.editorTabs
    implicitHeight: Skin.sizes.headingRow
    color: Skin.colors.panel

    RowLayout {
        anchors.fill: parent
        anchors.leftMargin: Skin.space.md
        anchors.rightMargin: Skin.space.md
        spacing: Skin.space.xs
        DeskButton {
            objectName: "editor-panel"
            symbol: "panel"
            flatStyle: true
            selected: bar.surface.showNav
            description: selected ? bar.labels.editorHidden : bar.labels.editorTree
            onClicked: {
                if (bar.surface.showNav) {
                    bar.surface.navigation = false
                } else {
                    bar.surface.showPanel(bar.surface.panel)
                }
            }
        }
        Avatar {
            id: projectIcon
            objectName: "editor-project-icon"
            visible: !bar.small && !!bar.session.project
            project: bar.session.project
            title: bar.title
            icon: bar.project?.icon || ""
            size: Skin.sizes.avatarRow
            TapHandler { onTapped: bar.surface.scope.open() }
        }
        DeskButton {
            objectName: "editor-scope"
            Layout.minimumWidth: Skin.sizes.button
            Layout.maximumWidth: Math.max(Skin.sizes.button, bar.width * (bar.small ? 0.39 : 0.31))
            symbol: bar.small || projectIcon.visible ? "" : "folder"
            text: bar.small ? bar.session.repo || bar.labels.project
                : [bar.title, bar.session.repo].filter(Boolean).join("  /  ") || bar.labels.editorUnnamed
            flatStyle: true
            dropdown: true
            description: bar.labels.editorOptions
            onClicked: bar.surface.scope.open()
        }
        Separator {
            visible: !bar.small
            vertical: true
        }
        DeskButton {
            objectName: "editor-branch"
            enabled: !bar.session.writing
            Layout.maximumWidth: bar.small ? Skin.sizes.button : bar.width * 0.27
            visible: !bar.small && bar.session.ready
            symbol: "branch"
            text: bar.session.git.branch
            flatStyle: true
            dropdown: true
            description: bar.session.root
            ink: Skin.colors.ok
            onClicked: bar.surface.branches.show()
        }
        Item { Layout.fillWidth: true }
        DeskButton {
            objectName: "editor-refresh"
            symbol: "refresh"
            flatStyle: true
            visible: !bar.small || !bar.session.ready
            enabled: !bar.session.writing
            description: bar.labels.editorRefresh
            onClicked: bar.session.reload()
        }
        DeskButton {
            objectName: "editor-save"
            symbol: "save"
            flatStyle: true
            selected: !!bar.current?.dirty
            enabled: !!bar.current?.dirty && !bar.session.writing && !bar.session.git.review
            description: bar.labels.editorSave + "  " + Commands.saveFile
            onClicked: bar.session.files.save(bar.current)
        }
        DeskButton {
            objectName: "editor-showChat"
            symbol: "spark"
            text: bar.width >= Skin.limits.split ? bar.labels.editorAgent : ""
            flatStyle: true
            selected: bar.session.desk.editorChat
            description: bar.labels.editorAgent
            onClicked: {
                if (selected) {
                    bar.surface.chatVisible = false
                } else {
                    bar.surface.showChat()
                }
            }
        }
        DeskButton {
            objectName: "editor-newChat"
            symbol: bar.surface.host.context.newChatStatus ? "clock" : "plus"
            flatStyle: true
            enabled: !!bar.session.scope && bar.surface.host.context.canStartChat
            description: !bar.session.scope ? bar.labels.treeChatProjectMain
                : bar.surface.host.context.newChatStatus || bar.labels.newChat
            onClicked: bar.session.compose()
        }
    }
}
