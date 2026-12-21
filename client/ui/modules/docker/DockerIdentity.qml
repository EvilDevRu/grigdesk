import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

RowLayout {
    id: bar
    required property var detail
    readonly property var pane: detail.pane
    readonly property var labels: pane.labels
    readonly property var entry: detail.entry
    readonly property bool paused: entry.state === "paused"
    readonly property bool showText: width >= Skin.limits.header
    readonly property string command: detail.running ? "restart" : paused ? "unpause" : "start"
    readonly property color stateColor: paused || entry.health === "unhealthy"
        ? Skin.colors.pending : detail.running ? Skin.colors.ok : Skin.colors.muted

    Layout.leftMargin: detail.inset
    Layout.rightMargin: Skin.space.row
    Layout.fillHeight: false
    Layout.preferredHeight: Skin.sizes.row + (detail.slim ? Skin.space.panel : Skin.space.section)
    spacing: Skin.space.xs

    Rectangle {
        visible: !bar.detail.slim
        implicitWidth: Skin.sizes.navigation
        implicitHeight: implicitWidth
        color: Skin.colors.active
        radius: Skin.radius.md
        Layout.rightMargin: Skin.space.md
        Glyph {
            anchors.centerIn: parent
            name: "cube"
            size: Skin.sizes.avatarSmall
            ink: Skin.colors.accent
        }
    }
    ColumnLayout {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        spacing: Skin.space.micro
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.md
            Caption {
                objectName: "docker-title"
                Layout.minimumWidth: 0
                text: bar.entry.name
                font.pixelSize: bar.detail.slim ? Skin.text.title : Skin.text.pageTitle
                font.weight: Skin.text.strong
            }
            Rectangle {
                implicitWidth: badge.implicitWidth + (bar.detail.slim ? 0 : Skin.space.xl)
                implicitHeight: Skin.sizes.usageLine
                color: bar.detail.slim ? "transparent" : Qt.alpha(bar.stateColor, 0.1)
                radius: Skin.radius.sm
                RowLayout {
                    id: badge
                    anchors.centerIn: parent
                    spacing: Skin.space.sm
                    DockerSignal {
                        running: bar.detail.running
                        problem: bar.paused || bar.entry.health === "unhealthy"
                    }
                    Caption {
                        visible: !bar.detail.slim
                        text: bar.pane.fmt.status(bar.entry)
                        font.pixelSize: Skin.text.caption
                        color: bar.stateColor
                    }
                }
            }
            Item {
                Layout.fillWidth: true
            }
        }
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: [bar.entry.image, bar.detail.slim && !bar.detail.running
                ? bar.pane.fmt.status(bar.entry) : bar.pane.fmt.uptime(bar.entry)]
                .filter(Boolean).join("  ·  ")
            color: Skin.colors.muted
            font.pixelSize: Skin.text.caption
        }
    }
    DeskButton {
        objectName: "docker-primary"
        flatStyle: !bar.showText
        enabled: bar.pane.writable
            && (bar.command !== "start" || bar.pane.fmt.stopped(bar.entry))
        symbol: bar.pane.fmt.symbols[bar.command]
        text: bar.showText ? description : ""
        description: bar.pane.fmt.commands[bar.command]
        onClicked: bar.pane.confirm.ask("containers", bar.entry, bar.command)
    }
    DeskButton {
        objectName: "docker-stop"
        visible: bar.detail.running
        enabled: bar.pane.writable
        flatStyle: !bar.showText
        ink: Skin.colors.warn
        symbol: "stop"
        description: bar.labels.stop
        onClicked: bar.pane.confirm.ask("containers", bar.entry, "stop")
    }
    DeskButton {
        objectName: "docker-options"
        enabled: bar.pane.writable
        flatStyle: true
        symbol: "more"
        description: bar.labels.dockerMore
        onClicked: bar.pane.actions.container(this, bar.entry)
    }
    DeskButton {
        objectName: "docker-close-detail"
        visible: bar.pane.split
        flatStyle: true
        symbol: "close"
        description: bar.labels.close
        onClicked: bar.pane.select("")
    }
}
