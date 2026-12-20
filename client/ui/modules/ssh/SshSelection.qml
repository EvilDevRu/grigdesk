pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: actions
    required property var pane
    required property var screen
    readonly property var labels: pane.labels
    readonly property var ssh: pane.ssh
    property string source: ""
    readonly property bool undo: !screen.selection.trim() && ssh.undoable && source === ssh.selected?.id

    color: Skin.colors.panel

    ColumnLayout {
        id: bar
        anchors.fill: parent
        anchors.margins: Skin.space.xs
        spacing: Skin.space.micro
        Caption {
            objectName: "ssh-quote-target"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.leftMargin: Skin.space.xs
            text: actions.ssh.chatTitle
                ? (actions.undo ? actions.labels.sshAdded : actions.labels.sshDestination)
                    .replace("{chat}", () => actions.ssh.chatTitle)
                : actions.labels.sshNoChat
            color: actions.undo ? Skin.colors.ok : Skin.colors.soft
            font.pixelSize: Skin.text.caption
        }
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.xs
            DeskButton {
                objectName: "ssh-copy"
                visible: !actions.undo
                symbol: "copy"
                description: actions.labels.copy
                flatStyle: true
                onClicked: actions.screen.copy()
            }
            DeskButton {
                objectName: "ssh-quote"
                visible: !actions.undo
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                symbol: "chat"
                text: actions.labels.sshQuote
                enabled: actions.ssh.canQuote
                primary: true
                onClicked: {
                    actions.source = actions.ssh.selected.id
                    actions.pane.host.events.quoteSelection(actions.ssh.chatId, actions.screen.selection)
                    actions.screen.clearSelection()
                }
            }
            DeskButton {
                objectName: "ssh-undo"
                visible: actions.undo
                Layout.fillWidth: true
                text: actions.labels.sshUndo
                onClicked: actions.pane.host.events.undoQuote(actions.ssh.chatId)
            }
            DeskButton {
                objectName: "ssh-clear-selection"
                flatStyle: true
                symbol: "close"
                description: actions.labels.close
                onClicked: {
                    if (actions.undo) {
                        actions.pane.host.events.dismissQuote(actions.ssh.chatId)
                    } else {
                        actions.screen.clearSelection()
                    }
                }
            }
        }
    }
}
