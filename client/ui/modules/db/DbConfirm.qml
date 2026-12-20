pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

DbForm {
    id: view
    required property var pane
    readonly property bool deleting: pane.screen === "remove"
    readonly property bool ssh: pane.screen === "stopSSH"
    readonly property var tunnel: pane.tunnels.find(t => t.id === pane.tunnel)
    DbText {
        visible: view.ssh
        color: Skin.colors.ink
        font.weight: Skin.text.strong
        text: !view.tunnel ? "" : view.tunnel.label + " · " + view.tunnel.role + "\n"
            + view.tunnel.user + "@" + view.tunnel.host + ":" + view.tunnel.port
    }
    DbCard {
        visible: !view.ssh
        db: view.pane.db
        entry: view.deleting ? view.pane.profile : view.pane.active
        Layout.fillWidth: true
        enabled: false
    }
    DbText {
        text: view.ssh ? view.pane.labels.dbStopSshHint
            : view.deleting ? view.pane.labels.dbDeleteHint : view.pane.labels.dbDisconnectHint
    }
    RowLayout {
        DeskButton {
            text: view.pane.labels.cancel
            onClicked: view.pane.navigateBack()
        }
        DeskButton {
            objectName: "db-confirm"
            Layout.fillWidth: true
            ink: Skin.colors.warn
            text: view.ssh ? view.pane.labels.dbStopSsh
                : view.deleting ? view.pane.labels.dbDelete : view.pane.labels.dbDisconnect
            enabled: !view.ssh || !!view.tunnel
            onClicked: {
                if (view.ssh) {
                    view.pane.db.send("closeSSH", {id: view.tunnel.id})
                    return
                }
                const id = view.deleting ? view.pane.profile.id : view.pane.db.selected
                view.pane.db.send(view.deleting ? "remove" : "close", {id: id})
            }
        }
    }
}
