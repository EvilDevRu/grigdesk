pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../components"
import "../state"
import "../theme"

ColumnLayout {
    id: pane
    required property Computers machines
    required property var labels
    property bool compact: false
    property bool shortScreen: false
    readonly property bool mobile: machines.hasScanner && !compact
    readonly property bool confirming: !!machines.preview
    spacing: Skin.space.lg

    Shortcut {
        sequences: [StandardKey.Paste]
        enabled: pane.visible && pane.machines.pairing && pane.machines.canChange
        onActivated: pane.machines.paste()
    }

    Loader {
        active: pane.mobile && !pane.confirming && !pane.shortScreen
        visible: active
        Layout.fillWidth: true
        Layout.preferredHeight: Math.min(184, pane.width * 0.56)
        Layout.bottomMargin: Skin.space.xl
        sourceComponent: Component {
            PairDevices {}
        }
    }
    Rectangle {
        visible: pane.mobile && pane.confirming && !pane.shortScreen
        Layout.alignment: Qt.AlignHCenter
        Layout.bottomMargin: Skin.space.lg
        implicitWidth: 76
        implicitHeight: implicitWidth
        color: Skin.colors.active
        radius: width / 2
        Glyph {
            anchors.centerIn: parent
            name: "server"
            ink: Skin.colors.accent
            size: 40
        }
    }
    RowLayout {
        visible: !pane.compact && !pane.mobile
        spacing: Skin.space.sm
        Layout.bottomMargin: Skin.space.sm
        Glyph {
            name: "server"
            size: Skin.sizes.machineIcon
            ink: Skin.colors.accent
        }
        Repeater {
            model: 3
            Dot {
                required property int index
                implicitWidth: Skin.sizes.emphasis * 2
                color: [Skin.colors.accent, Skin.colors.muted, Skin.colors.ok][index]
            }
        }
        Glyph {
            name: "rack"
            size: Skin.sizes.machineIcon
            ink: Skin.colors.ok
        }
    }
    Caption {
        Layout.fillWidth: true
        text: pane.confirming ? pane.labels.pairVerify : pane.labels.connectTitle
        font.pixelSize: pane.mobile ? Math.max(Skin.text.pageTitle, Math.min(24, Math.floor(pane.width / 14)))
            : pane.compact ? Skin.text.title : Skin.text.dialogTitle
        horizontalAlignment: pane.mobile ? Text.AlignHCenter : Text.AlignLeft
        font.weight: Skin.text.bold
        wrapMode: Text.Wrap
    }
    Rectangle {
        Layout.fillWidth: true
        Layout.topMargin: pane.mobile ? Skin.space.md : 0
        visible: pane.confirming
        implicitHeight: addresses.implicitHeight + (pane.mobile ? 2 * Skin.space.xl : 0)
        color: pane.mobile ? Skin.colors.panel : "transparent"
        border.width: pane.mobile ? 1 : 0
        border.color: Skin.colors.line
        radius: Skin.radius.dialog
        ColumnLayout {
            id: addresses
            anchors.fill: parent
            anchors.margins: pane.mobile ? Skin.space.xl : 0
            spacing: Skin.space.md
            Caption {
                objectName: "pairAddress"
                Layout.fillWidth: true
                text: pane.machines.pairingName || pane.machines.preview
                font.pixelSize: Skin.text.brand
                font.weight: Skin.text.strong
                wrapMode: Text.WrapAnywhere
                color: pane.mobile ? Skin.colors.ink : Skin.colors.ok
            }
            Caption {
                objectName: "pairDirect"
                Layout.fillWidth: true
                visible: pane.machines.directAddresses.length > 0
                elide: Text.ElideNone
                color: Skin.colors.soft
                wrapMode: Text.Wrap
                lineHeight: Skin.text.reading
                text: pane.machines.directAddresses.map(address =>
                    pane.labels.relayDirect.replace("{address}", address)).join("\n")
            }
            Caption {
                objectName: "pairRelay"
                Layout.fillWidth: true
                visible: !!pane.machines.relayAddress
                elide: Text.ElideNone
                color: Skin.colors.soft
                wrapMode: Text.Wrap
                text: pane.labels.relayVia.replace("{address}", pane.machines.relayAddress)
            }
        }
    }
    Caption {
        Layout.fillWidth: true
        text: pane.confirming ? pane.labels.pairVerifyHint
            : pane.machines.hasScanner ? pane.labels.pairScanInstruction : pane.labels.pairInstruction
        color: Skin.colors.soft
        font.pixelSize: pane.mobile ? Skin.text.brand : pane.compact ? Skin.text.body : Skin.text.label
        horizontalAlignment: pane.mobile ? Text.AlignHCenter : Text.AlignLeft
        wrapMode: Text.Wrap
        lineHeight: Skin.text.reading
    }
    Caption {
        objectName: "pairProblem"
        Layout.fillWidth: true
        visible: !!text
        text: pane.machines.problem ? pane.machines.explanation(pane.machines.problem, 0, pane.labels) : ""
        horizontalAlignment: pane.mobile ? Text.AlignHCenter : Text.AlignLeft
        color: Skin.colors.warn
        wrapMode: Text.Wrap
    }
    component PairButton: DeskButton {
        height: pane.mobile ? 52 : Skin.sizes.menuItem
        width: pane.mobile ? parent.width : Math.min(implicitWidth, parent.width)
        cornerRadius: pane.mobile ? Skin.radius.dialog : Skin.radius.button
        iconSize: pane.mobile ? Skin.sizes.iconAction : Skin.sizes.iconButton
        font.pixelSize: pane.mobile ? Skin.text.brand : Skin.text.label
        labelWeight: Skin.text.strong
        enabled: pane.machines.canChange
    }
    Flow {
        Layout.fillWidth: true
        Layout.topMargin: pane.mobile && !pane.shortScreen ? Skin.space.xl : Skin.space.md
        spacing: pane.mobile ? Skin.space.lg : Skin.space.md

        PairButton {
            objectName: "scanPairing"
            visible: pane.machines.hasScanner && !pane.confirming
            primary: true
            symbol: "qr"
            text: pane.labels.pairScan
            onClicked: pane.machines.scan(pane.labels.pairScanPrompt)
        }
        PairButton {
            objectName: "pastePairing"
            visible: !pane.confirming
            primary: !pane.machines.hasScanner
            symbol: "paste"
            text: pane.labels.pairPaste
            onClicked: pane.machines.paste()
        }
        PairButton {
            objectName: "confirmPairing"
            visible: pane.confirming
            primary: true
            symbol: "check"
            text: pane.machines.busy ? pane.labels.connectingNow : pane.labels.connectNow
            onClicked: pane.machines.confirm()
        }
        PairButton {
            visible: pane.confirming
            flatStyle: !pane.mobile
            symbol: pane.mobile ? "paste" : ""
            text: pane.labels.pairAnother
            onClicked: pane.machines.paste()
        }
        PairButton {
            objectName: "cancelPairing"
            visible: !!pane.machines.current || !!pane.machines.target || pane.confirming
            flatStyle: pane.mobile
            text: pane.labels.cancel
            enabled: !pane.machines.busy
            onClicked: pane.machines.cancel()
        }
    }
}
