pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: foot
    required property var pane
    readonly property var db: pane.db
    readonly property var access: db.session?.chatAccess
    readonly property bool allowed: !!db.session?.agentAllowed
    readonly property var labels: pane.labels
    spacing: Skin.space.xs
    Separator {
        Layout.fillWidth: true
    }
    RowLayout {
        spacing: Skin.space.xs
        DeskButton {
            objectName: "db-access"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            symbol: foot.allowed ? "spark" : "shield"
            text: foot.access ? foot.access.title
                : foot.allowed ? foot.labels.dbProjectWide : foot.labels.dbClosed
            description: foot.labels.dbAccess
            enabled: !foot.db.busy
            ink: foot.allowed ? Skin.colors.ok : Skin.colors.muted
            font.pixelSize: Skin.text.caption
            flatStyle: true
            alignLeft: true
            onClicked: foot.pane.grant()
        }
        DeskButton {
            objectName: "db-access-action"
            text: foot.allowed ? foot.labels.dbRevoke : foot.labels.dbSetup
            font.pixelSize: Skin.text.caption
            enabled: !foot.db.busy
            ink: foot.allowed ? Skin.colors.warn : Skin.colors.accent
            flatStyle: foot.allowed
            selected: !foot.allowed
            onClicked: {
                if (foot.allowed) {
                    foot.db.send("revoke", {id: foot.db.selected})
                } else {
                    foot.pane.grant()
                }
            }
        }
    }
}
