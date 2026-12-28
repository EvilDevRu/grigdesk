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
    property bool mobile: false
    property real buttonGap: Skin.space.md
    readonly property bool confirming: !!machines.preview
    readonly property bool choosing: !compact && !confirming && !machines.target
        && machines.computers.length > 0
    spacing: Skin.space.lg

    Shortcut {
        sequences: [StandardKey.Paste]
        enabled: pane.visible && pane.machines.pairing && pane.machines.canChange
        onActivated: pane.machines.paste()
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
        text: pane.choosing ? pane.labels.chooseComputer
            : pane.confirming ? pane.labels.pairVerify
            : pane.mobile ? pane.labels.mobilePairTitle : pane.labels.connectTitle
        font.pixelSize: pane.mobile ? Skin.text.startupTitle(pane.width)
            : pane.compact ? Skin.text.title : Skin.text.dialogTitle
        horizontalAlignment: pane.mobile ? Text.AlignHCenter : Text.AlignLeft
        font.weight: Skin.text.bold
        elide: Text.ElideNone
        wrapMode: Text.Wrap
    }
    RemoveComputer {
        id: removal
        machines: pane.machines
        labels: pane.labels
    }
    Repeater {
        model: pane.choosing ? pane.machines.computers : []
        RowLayout {
            id: row
            required property var modelData
            Layout.fillWidth: true
            spacing: Skin.space.sm

            DeskButton {
                objectName: "savedComputer-" + row.modelData.id
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Layout.preferredHeight: pane.mobile ? Skin.sizes.startupAction : Skin.sizes.menuItem
                symbol: row.modelData.id === 1 ? "server" : "rack"
                alignLeft: true
                text: pane.machines.title(row.modelData.id, pane.labels)
                description: row.modelData.address
                enabled: pane.machines.canChange
                onClicked: pane.machines.choose(row.modelData.id)
            }
            DeskButton {
                objectName: "forgetSaved-" + row.modelData.id
                symbol: "trash"
                flatStyle: true
                description: pane.labels.removeComputer
                enabled: pane.machines.canChange
                onClicked: removal.ask(row.modelData.id)
            }
        }
    }
    DeskButton {
        objectName: "restoreLocal"
        visible: pane.machines.hiddenLocal && !pane.confirming
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        text: visible ? pane.labels.restoreLocal : ""
        symbol: "server"
        enabled: pane.machines.canChange
        onClicked: pane.machines.choose(1)
    }
    Separator {
        Layout.fillWidth: true
        visible: pane.choosing || (pane.machines.hiddenLocal && !pane.confirming)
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
                elide: Text.ElideNone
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
        Layout.alignment: pane.mobile ? Qt.AlignHCenter : Qt.AlignLeft
        Layout.maximumWidth: pane.mobile && !pane.confirming ? Skin.sizes.startupHint : Infinity
        text: pane.choosing ? pane.labels.connectAnother
            : pane.confirming ? pane.labels.pairVerifyHint
            : pane.mobile && pane.machines.hasScanner ? pane.labels.mobilePairHint
            : pane.machines.hasScanner ? pane.labels.pairScanInstruction : pane.labels.pairInstruction
        color: Skin.colors.soft
        elide: Text.ElideNone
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
        elide: Text.ElideNone
        wrapMode: Text.Wrap
    }
    component PairButton: StartupButton {
        mobile: pane.mobile
        enabled: pane.machines.canChange
    }
    Flow {
        Layout.fillWidth: true
        Layout.topMargin: pane.buttonGap
        spacing: pane.mobile ? Skin.space.lg : Skin.space.md

        PairButton {
            objectName: "scanPairing"
            visible: pane.machines.hasScanner && !pane.confirming
            primary: !pane.choosing
            symbol: "qr"
            text: pane.labels.pairScan
            onClicked: pane.machines.scan(pane.labels.pairScanPrompt)
        }
        PairButton {
            objectName: "pastePairing"
            visible: !pane.confirming
            primary: !pane.choosing && !pane.machines.hasScanner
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
