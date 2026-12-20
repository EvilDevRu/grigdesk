pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../components"
import "../services"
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
    readonly property bool small: frameInset > 0 && available < Skin.limits.narrowBar
    readonly property var desk: nav.desk
    readonly property var labels: nav.labels
    readonly property alias usagePanel: providers.panel
    implicitHeight: Skin.sizes.bar
    color: Skin.colors.rail
    RowLayout {
        anchors.fill: parent
        anchors.leftMargin: bar.small ? Skin.space.md : Skin.space.lg
        anchors.rightMargin: bar.frameInset + (bar.small ? Skin.space.xs : Skin.space.md)
        spacing: bar.small ? Skin.space.micro : Skin.space.tool
        Image {
            source: "qrc:/icon.png"
            sourceSize: Qt.size(76, 76)
            Layout.preferredWidth: 23
            Layout.preferredHeight: 23
        }
        Caption {
            visible: bar.available >= Skin.limits.barLabel || (!bar.small && !bar.desk.localMode
                && !bar.operations.visible.length && !bar.nav.error)
            text: "GrigDesk"
            Layout.leftMargin: Skin.space.tool
            Layout.rightMargin: Skin.space.lg
            font.pixelSize: Skin.text.brand
            font.weight: Skin.text.bold
        }
        Separator {
            vertical: true
            visible: !bar.nav.phone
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
            description: (selected ? bar.labels.exitFocus : bar.labels.focusMode)
                + "   " + Commands.focusMode
            onClicked: bar.desk.focusMode = !bar.desk.focusMode
        }
        ProviderStrip {
            id: providers
            Layout.fillWidth: true
            Layout.fillHeight: true
            desk: bar.desk
            phone: bar.nav.phone
            draggable: bar.frameInset > 0
            readonly property int gap: bar.nav.phone ? Skin.space.xs : Skin.space.md
            rightInset: timers.width ? timers.width + gap : 0
            TimerStrip {
                id: timers
                anchors.verticalCenter: parent.verticalCenter
                anchors.right: parent.right
                labels: bar.labels
                timers: bar.desk.boardTimers
                room: providers.width - providers.reserveWidth - providers.gap
                    - (providers.total ? providers.minWidth : 0)
            }
        }
        DeskButton {
            objectName: "retryMenu"
            visible: !!bar.nav.error
            flatStyle: true
            symbol: "refresh"
            description: bar.labels.menuError + " · " + bar.labels.retry
            ink: Skin.colors.warn
            enabled: !bar.nav.loading
            onClicked: bar.nav.refresh(false)
        }
        Repeater {
            model: bar.operations.visible
            delegate: DeskButton {
                required property var modelData
                objectName: "operation-" + modelData.symbol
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
            font.pixelSize: Skin.text.caption
            description: bar.labels.connection
            ink: bar.desk.localMode ? Skin.colors.ok : Skin.colors.muted
            onClicked: bar.desk.settings("connection")
        }
        Separator {
            vertical: true
            visible: !bar.nav.phone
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
            Dot {
                visible: bar.unread > 0
                x: parent.width - Skin.space.itemInset
                y: Skin.space.sm
                width: Skin.space.sm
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
