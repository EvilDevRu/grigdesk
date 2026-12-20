import QtQuick
import QtQuick.Layouts
import "../theme"

RowLayout {
    id: pane
    required property var host
    readonly property var nav: host.nav
    readonly property var labels: nav.labels
    readonly property bool dock: host.dock
    readonly property string prefix: dock ? "dock-" : "section-"

    spacing: Skin.space.hairline

    DeskButton {
        objectName: pane.prefix + "detach"
        visible: pane.dock && !Skin.touch && (!pane.nav.phone || pane.nav.detached)
        symbol: pane.nav.detached ? "panel" : "detach"
        description: pane.nav.detached ? pane.labels.attachDock : pane.labels.detach
        flatStyle: true
        onClicked: {
            pane.nav.expanded = false
            pane.nav.detached = !pane.nav.detached
        }
    }
    DeskButton {
        objectName: pane.prefix + "expand"
        visible: pane.dock && !pane.nav.detached && pane.nav.desk.logicalWidth >= Skin.limits.dock
        symbol: pane.nav.expanded ? "restore" : "maximize"
        description: pane.nav.expanded ? pane.labels.restoreDock : pane.labels.expandDock
        flatStyle: true
        onClicked: pane.nav.expanded = !pane.nav.expanded
    }
    DeskButton {
        objectName: pane.prefix + "close"
        visible: !pane.host.frameInset
        symbol: "close"
        description: pane.labels.close
        flatStyle: true
        onClicked: {
            if (pane.dock) {
                pane.nav.closeTool()
            } else {
                pane.nav.section = "chats"
            }
        }
    }
}
