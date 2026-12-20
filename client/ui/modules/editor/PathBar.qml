import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Rectangle {
    id: bar
    required property var pane
    readonly property var session: pane.session
    readonly property var labels: pane.labels
    readonly property bool wide: width > Skin.limits.context
    implicitHeight: Skin.sizes.bar
    color: Skin.colors.base

    RowLayout {
        anchors.fill: parent
        anchors.leftMargin: Skin.space.md
        anchors.rightMargin: Skin.space.sm
        spacing: Skin.space.xs
        DeskButton {
            objectName: "editor-path-" + bar.pane.path
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: bar.pane.path.split("/").join("  ›  ")
            description: bar.pane.path
            alignLeft: true
            flatStyle: true
            selected: bar.session.files.split && bar.pane.active
            font.pixelSize: Skin.text.caption
            onClicked: {
                bar.session.surface.showPanel("files")
                bar.session.reveal(bar.pane.path)
            }
        }
        DeskButton {
            visible: bar.wide && bar.pane.input.canUndo
            symbol: "back"
            description: bar.labels.editorUndo
            flatStyle: true
            onClicked: bar.pane.input.undo()
        }
        DeskButton {
            visible: bar.wide && bar.pane.input.canRedo
            symbol: "right"
            description: bar.labels.editorRedo
            flatStyle: true
            onClicked: bar.pane.input.redo()
        }
        DeskButton {
            visible: bar.width > Skin.limits.form
            symbol: "history"
            description: bar.labels.editorFileLog
            flatStyle: true
            onClicked: bar.session.git.fileHistory(bar.pane.path)
        }
        DeskButton {
            symbol: "search"
            flatStyle: true
            description: bar.labels.editorFind + "  " + Commands.display("find", false)
            onClicked: bar.pane.finder.show("find")
        }
        DeskButton {
            objectName: "editor-menu-" + bar.pane.path
            symbol: "more"
            flatStyle: true
            description: bar.labels.actions
            onClicked: bar.pane.menu.showButton()
        }
    }
}
