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
    readonly property bool confirming: !!machines.preview
    spacing: Skin.space.lg

    Shortcut {
        sequences: [StandardKey.Paste]
        enabled: pane.visible && pane.machines.pairing && pane.machines.canChange
        onActivated: pane.machines.paste()
    }

    RowLayout {
        visible: !pane.compact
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
        font.pixelSize: pane.compact ? Skin.text.title : Skin.text.dialogTitle
        font.weight: Skin.text.bold
        wrapMode: Text.Wrap
    }
    Caption {
        objectName: "pairAddress"
        Layout.fillWidth: true
        visible: pane.confirming
        text: pane.machines.pairingName || pane.machines.preview
        font.pixelSize: Skin.text.brand
        font.weight: Skin.text.strong
        wrapMode: Text.WrapAnywhere
        color: Skin.colors.ok
    }
    Caption {
        objectName: "pairDirect"
        Layout.fillWidth: true
        visible: pane.confirming && pane.machines.directAddresses.length > 0
        elide: Text.ElideNone
        wrapMode: Text.Wrap
        lineHeight: Skin.text.reading
        text: pane.machines.directAddresses.map(address =>
            pane.labels.relayDirect.replace("{address}", address)).join("\n")
    }
    Caption {
        objectName: "pairRelay"
        Layout.fillWidth: true
        visible: pane.confirming && !!pane.machines.relayAddress
        elide: Text.ElideNone
        wrapMode: Text.Wrap
        text: pane.labels.relayVia.replace("{address}", pane.machines.relayAddress)
    }
    Caption {
        Layout.fillWidth: true
        text: pane.confirming ? pane.labels.pairVerifyHint : pane.labels.pairInstruction
        color: Skin.colors.soft
        font.pixelSize: pane.compact ? Skin.text.body : Skin.text.label
        wrapMode: Text.Wrap
        lineHeight: Skin.text.reading
    }
    Caption {
        objectName: "pairProblem"
        Layout.fillWidth: true
        visible: !!text
        text: pane.machines.problem ? pane.machines.explanation(pane.machines.problem, 0, pane.labels) : ""
        color: Skin.colors.warn
        wrapMode: Text.Wrap
    }
    Flow {
        Layout.fillWidth: true
        Layout.topMargin: Skin.space.md
        spacing: Skin.space.md

        DeskButton {
            objectName: "pastePairing"
            visible: !pane.confirming
            primary: true
            font.pixelSize: Skin.text.label
            labelWeight: Skin.text.strong
            symbol: "paste"
            text: pane.labels.pairPaste
            height: Skin.sizes.menuItem
            width: Math.min(implicitWidth, parent.width)
            enabled: pane.machines.canChange
            onClicked: pane.machines.paste()
        }
        DeskButton {
            objectName: "confirmPairing"
            visible: pane.confirming
            primary: true
            font.pixelSize: Skin.text.label
            labelWeight: Skin.text.strong
            symbol: "check"
            text: pane.machines.busy ? pane.labels.connectingNow : pane.labels.connectNow
            height: Skin.sizes.menuItem
            enabled: pane.machines.canChange
            onClicked: pane.machines.confirm()
        }
        DeskButton {
            visible: pane.confirming
            flatStyle: true
            text: pane.labels.pairAnother
            height: Skin.sizes.menuItem
            enabled: pane.machines.canChange
            onClicked: pane.machines.paste()
        }
        DeskButton {
            objectName: "cancelPairing"
            visible: !!pane.machines.current || !!pane.machines.target || pane.confirming
            text: pane.labels.cancel
            height: Skin.sizes.menuItem
            enabled: !pane.machines.busy
            onClicked: pane.machines.cancel()
        }
    }
}
