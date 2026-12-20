pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../components"
import "../theme"
import "../state"

Rectangle {
    id: bar
    required property Navigation nav
    required property AppEvents events
    required property bool unreadOnly
    required property Operations operations
    required property int unread
    required property int frameInset
    readonly property real available: width - frameInset
    readonly property bool small: frameInset > 0 && available < 350
    readonly property var desk: nav.desk
    readonly property var labels: nav.labels
    implicitHeight: Skin.touch ? 48 : 41
    color: Skin.rail
    RowLayout {
        anchors.fill: parent
        anchors.leftMargin: bar.small ? 8 : 12
        anchors.rightMargin: bar.frameInset + (bar.small ? 4 : 8)
        spacing: bar.small ? 2 : 5
        Image {
            source: "qrc:/icon.png"
            sourceSize: Qt.size(76, 76)
            Layout.preferredWidth: 23
            Layout.preferredHeight: 23
        }
        Caption {
            visible: bar.available >= 460 || (!bar.small && !bar.desk.localMode
                && !bar.operations.visible.length && !bar.nav.error)
            text: "GrigDesk"
            Layout.leftMargin: 5
            Layout.rightMargin: 12
            font.pixelSize: 15
            font.weight: Font.Bold
        }
        Rectangle {
            visible: !bar.nav.phone
            implicitHeight: 16
            implicitWidth: 1
            color: Skin.line
        }
        DeskButton {
            objectName: "collapseList"
            visible: !bar.desk.compact && bar.nav.inChat && !bar.desk.focusMode
            flatStyle: true
            symbol: "panel"
            description: bar.labels.panel
            selected: bar.desk.collapsed
            onClicked: bar.desk.collapsed = !bar.desk.collapsed
        }
        DeskButton {
            objectName: "focusMode"
            visible: bar.desk.canFocus || bar.desk.focusMode
            flatStyle: true
            selected: bar.desk.focusMode
            symbol: selected ? "restore" : "focus"
            description: (selected ? bar.labels.exitFocus : bar.labels.focusMode) + "   Ctrl+Shift+F"
            onClicked: bar.desk.focusMode = !bar.desk.focusMode
        }
        Item { Layout.fillWidth: true }
        DeskButton {
            objectName: "retryMenu"
            visible: !!bar.nav.error
            flatStyle: true
            symbol: "refresh"
            description: bar.labels.menuError + " · " + bar.labels.retry
            ink: Skin.warn
            enabled: !bar.nav.loading
            onClicked: bar.nav.refresh(false)
        }
        Repeater {
            model: bar.operations.visible
            delegate: DeskButton {
                required property var modelData
                symbol: modelData.symbol
                selected: true
                text: bar.desk.compact ? "" : modelData.label
                description: modelData.description
                onClicked: modelData.activate()
            }
        }
        DeskButton {
            objectName: "connectionStatus"
            symbol: "server"
            flatStyle: true
            dropdown: !bar.nav.phone
            text: bar.small ? "" : bar.desk.localMode ? bar.labels.local + " · " + bar.desk.port
                : bar.labels.demo
            font.pixelSize: 12
            description: bar.labels.connection
            ink: bar.desk.localMode ? Skin.ok : Skin.muted
            onClicked: bar.desk.settings("connection")
        }
        Rectangle {
            visible: !bar.nav.phone
            implicitHeight: 16
            implicitWidth: 1
            color: Skin.line
        }
        DeskButton {
            objectName: "unread"
            visible: !bar.desk.compact && !bar.desk.focusMode
            flatStyle: true
            symbol: "unread"
            selected: bar.unreadOnly
            description: bar.labels.unread + " · " + bar.unread
            onClicked: {
                bar.nav.home()
                bar.desk.collapsed = false
                bar.events.toggleUnread()
            }
            Rectangle {
                visible: bar.unread > 0
                x: parent.width - 11
                y: 6
                width: 6
                height: 6
                radius: 3
                color: Skin.accent
            }
        }
        DeskButton {
            objectName: "settings"
            description: bar.labels.settings
            flatStyle: true
            symbol: "settings"
            onClicked: bar.desk.settings()
        }
    }
}
