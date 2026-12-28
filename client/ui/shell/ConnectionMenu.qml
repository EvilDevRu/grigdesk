pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../components"
import "../state"
import "../theme"

Popup {
    id: popup

    required property Computers machines
    required property var labels
    required property string language
    required property var reader
    required property var relayReader
    required property Item trigger

    readonly property var currentMachine: machines.computer(machines.current)
    readonly property string address: currentMachine?.address || ""
    readonly property bool relayOnly: !!currentMachine?.relayOnly
    readonly property string machine: machines.title(machines.current, labels)
    readonly property bool canClose: !machines.busy || machines.waiting
    readonly property bool listing: !machines.pairing && !invite.active && !relay.active
    readonly property var singleRelay: relay.relays.length === 1 ? relay.relays[0] : null
    readonly property real heightLimit: (parent.height - y) / scale - Skin.space.sm
    property bool details: false

    signal devicesRequested()

    parent: Overlay.overlay
    modal: true
    focus: true
    padding: Skin.space.lg
    scale: Skin.zoom
    transformOrigin: Popup.TopLeft
    width: Math.min(Skin.sizes.connectionMenu, parent.width / scale - 2 * Skin.space.sm)
    height: Math.min(menu.implicitHeight + 2 * padding, heightLimit)
    closePolicy: canClose ? Popup.CloseOnEscape | Popup.CloseOnPressOutside : Popup.NoAutoClose
    background: PopupSurface {
        objectName: "connectionSurface"
    }
    Overlay.modal: Rectangle {
        color: Skin.colors.menuShade
    }

    /**
     * Привязываем меню к правому краю кнопки даже при масштабировании окна.
     * На узком экране доступна вся ширина с небольшим отступом от рамки.
     */
    function position() {
        const at = trigger.mapToItem(parent, trigger.width, trigger.height)
        x = Math.max(Skin.space.sm, Math.min(at.x, parent.width - Skin.space.sm) - width * scale)
        y = at.y + Skin.space.sm
    }

    onAboutToShow: {
        scroller.contentY = 0
        position()
        relay.refresh()
    }
    onAboutToHide: {
        invite.clear()
        relay.clear()
    }
    onClosed: {
        details = false
        machines.cancel()
        trigger.forceActiveFocus()
    }
    onListingChanged: scroller.contentY = 0

    Connections {
        target: popup.parent
        function onWidthChanged() {
            if (popup.visible) {
                popup.position()
            }
        }
    }
    Connections {
        target: popup.machines
        function onActivated() {
            popup.close()
        }
    }

    RemoveComputer {
        id: removal
        machines: popup.machines
        labels: popup.labels
    }

    DeviceInvitation {
        id: invite
        reader: popup.reader
        port: popup.machines.online && !popup.machines.switching ? popup.machines.port : 0
        onSetupNeeded: {
            clear()
            relay.open()
        }
    }

    RelaySetup {
        id: relay
        reader: popup.relayReader
        port: invite.port
        onPhaseChanged: scroller.contentY = 0
        onInviteRequested: relayId => {
            clear()
            invite.start("phone", relayId)
        }
    }

    component MachineEntry: DeskButton {
        id: entry

        required property int number

        objectName: "computer-" + number
        Layout.fillWidth: true
        Layout.preferredHeight: Skin.sizes.row
        selected: number === popup.machines.current
        enabled: selected || popup.machines.canChange
        flatStyle: true
        text: popup.machines.title(number, popup.labels)
        onClicked: {
            if (!selected) {
                popup.machines.choose(number)
            } else if (popup.canClose) {
                popup.close()
            }
        }
        contentItem: RowLayout {
            spacing: Skin.space.lg
            Glyph {
                name: entry.number === 1 ? "server" : "rack"
                ink: entry.selected ? status.color : Skin.colors.muted
            }
            ColumnLayout {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                spacing: Skin.space.micro
                Caption {
                    Layout.fillWidth: true
                    text: entry.text
                    font.weight: Skin.text.strong
                    font.pixelSize: Skin.text.label
                }
                Caption {
                    Layout.fillWidth: true
                    text: entry.number === 1 ? popup.labels.localServer : popup.labels.remoteServer
                    color: Skin.colors.muted
                    font.pixelSize: Skin.text.caption
                }
            }
            Glyph {
                visible: entry.selected
                name: "check"
                ink: status.color
            }
        }
    }

    component InviteButton: DeskButton {
        id: button

        required property string method

        Layout.fillWidth: true
        Layout.preferredWidth: 1
        Layout.minimumWidth: 0
        Layout.preferredHeight: Skin.sizes.row
        enabled: !!invite.port
        selected: hovered
        description: text + " · " + method
        leftPadding: Skin.space.md
        rightPadding: Skin.space.md
        contentItem: RowLayout {
            spacing: Skin.space.md
            Glyph {
                name: button.symbol
                ink: Skin.colors.accent
            }
            ColumnLayout {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                spacing: Skin.space.micro
                Caption {
                    Layout.fillWidth: true
                    text: button.text
                    font.weight: Skin.text.strong
                    color: button.hovered ? Skin.colors.accent : Skin.colors.ink
                }
                Caption {
                    Layout.fillWidth: true
                    text: button.method
                    color: Skin.colors.muted
                    font.pixelSize: Skin.text.caption
                }
            }
        }
    }

    contentItem: Flickable {
        id: scroller

        objectName: "connectionMenu"
        clip: true
        contentWidth: width
        contentHeight: menu.implicitHeight
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: ScrollBar {}
        ColumnLayout {
            id: menu
            width: scroller.width
            spacing: Skin.space.sm

            RowLayout {
                Layout.fillWidth: true
                Layout.leftMargin: popup.listing ? Skin.space.md : 0
                Layout.bottomMargin: Skin.space.xs
                visible: !popup.machines.pairing
                spacing: Skin.space.sm

                DeskButton {
                    objectName: "inviteBack"
                    visible: invite.active || relay.active
                    symbol: "back"
                    flatStyle: true
                    description: popup.labels.connection
                    onClicked: {
                        invite.clear()
                        relay.refresh()
                    }
                }
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: relay.active ? popup.labels.relayTitle : !invite.active ? popup.labels.connection
                        : invite.viaRelay ? popup.labels.relayDevice
                        : invite.phone ? popup.labels.invitePhoneTitle : popup.labels.inviteComputerTitle
                    font.pixelSize: Skin.text.compactTitle
                    font.weight: Skin.text.strong
                    wrapMode: Text.Wrap
                }
                Dot {
                    visible: popup.listing
                    color: status.color
                }
                Caption {
                    id: status
                    objectName: "networkState"
                    visible: popup.listing
                    color: popup.machines.switching ? Skin.colors.pending
                        : popup.machines.online ? Skin.colors.ok : Skin.colors.warn
                    text: popup.machines.switching ? popup.labels.connectingNow
                        : popup.machines.online ? popup.labels.onlineState : popup.labels.offlineState
                }
                DeskButton {
                    objectName: "connectionClose"
                    symbol: "close"
                    flatStyle: true
                    enabled: popup.canClose
                    description: popup.labels.close
                    onClicked: popup.close()
                }
            }

            PairComputer {
                visible: popup.machines.pairing
                Layout.fillWidth: true
                Layout.margins: Skin.space.md
                machines: popup.machines
                labels: popup.labels
                compact: true
            }

            RelayPane {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Layout.margins: Skin.space.sm
                visible: relay.active
                flow: relay
                labels: popup.labels
                language: popup.language
                machine: popup.machine
            }

            InvitationPane {
                availableWidth: Math.max(0, popup.availableWidth - 2 * Skin.space.sm)
                heightLimit: Math.max(0, popup.heightLimit - 2 * popup.padding)
                Layout.preferredWidth: availableWidth
                Layout.margins: Skin.space.sm
                visible: invite.active
                labels: popup.labels
                flow: invite
                machine: popup.machine
                address: popup.address
                relayOnly: popup.relayOnly
                relayAvailable: !!popup.singleRelay?.available
                remote: popup.machines.current < 0
                onDone: popup.close()
                onRelayRequested: {
                    invite.clear()
                    if (popup.singleRelay?.available) {
                        invite.start("phone", popup.singleRelay.id)
                    } else {
                        relay.open()
                    }
                }
                onDevicesRequested: {
                    popup.close()
                    popup.devicesRequested()
                }
            }

            ColumnLayout {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                visible: popup.listing
                spacing: Skin.space.xs

                MachineEntry {
                    number: popup.machines.current
                }
                Caption {
                    readonly property string issue: popup.machines.problem || popup.machines.outage
                    Layout.fillWidth: true
                    Layout.margins: Skin.space.sm
                    visible: !!issue
                    text: issue ? popup.machines.explanation(issue, popup.machines.problem
                        ? popup.machines.target : popup.machines.current, popup.labels) : ""
                    color: Skin.colors.warn
                    wrapMode: Text.Wrap
                }
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    Layout.margins: Skin.space.md
                    text: popup.machines.current === 1 ? popup.labels.inviteLocal
                        : popup.labels.inviteTo.replace("{machine}", () => popup.machine)
                    font.pixelSize: Skin.text.label
                    font.weight: Skin.text.strong
                    wrapMode: Text.Wrap
                    elide: Text.ElideNone
                }
                RowLayout {
                    Layout.fillWidth: true
                    spacing: Skin.space.md
                    InviteButton {
                        objectName: "invitePhone"
                        symbol: "phone"
                        text: popup.labels.invitePhone
                        method: popup.labels.inviteQr
                        onClicked: invite.start("phone")
                    }
                    InviteButton {
                        objectName: "inviteComputer"
                        symbol: "laptop"
                        text: popup.labels.inviteComputer
                        method: popup.labels.inviteString
                        onClicked: invite.start("computer")
                    }
                }
                Separator {
                    Layout.fillWidth: true
                    Layout.margins: Skin.space.sm
                }
                InviteButton {
                    objectName: "remoteAccess"
                    symbol: "browser"
                    flatStyle: true
                    text: popup.labels.relayTitle
                    method: {
                        const link = popup.singleRelay
                        if (!link) {
                            return relay.relays.length ? popup.labels.relayTab : popup.labels.relayInstall
                        }
                        const state = !link.enabled ? popup.labels.relayResume
                            : link.available ? popup.labels.relayVps
                            : link.link.state === "waiting_vpn" ? popup.labels.relayWaitingVpn
                            : popup.labels.relayOffline
                        return state + " · " + link.host
                    }
                    onClicked: relay.open()
                }
                DeskButton {
                    objectName: "relayDisconnect"
                    visible: !!popup.singleRelay?.enabled
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: popup.labels.relayDisconnect
                    ink: Skin.colors.accent
                    enabled: !!relay.port
                    onClicked: relay.askDisconnect(popup.singleRelay)
                }
                Caption {
                    objectName: "relayDisconnected"
                    visible: relay.disconnected
                    Layout.fillWidth: true
                    Layout.margins: Skin.space.sm
                    text: popup.labels.relayDisconnected
                    color: Skin.colors.ok
                    wrapMode: Text.Wrap
                }
                Separator {
                    Layout.fillWidth: true
                    Layout.margins: Skin.space.sm
                }
                DeskButton {
                    objectName: "reconnect"
                    Layout.fillWidth: true
                    symbol: "refresh"
                    flatStyle: true
                    alignLeft: true
                    enabled: !popup.machines.busy && !popup.machines.dictating
                    text: popup.labels.reconnect
                    onClicked: popup.machines.choose(popup.machines.current)
                }
                DeskButton {
                    objectName: "disconnectComputer"
                    Layout.fillWidth: true
                    symbol: "disconnect"
                    flatStyle: true
                    alignLeft: true
                    enabled: popup.machines.canChange
                    text: popup.labels.disconnectComputer
                    onClicked: popup.machines.disconnectComputer()
                }
                DeskButton {
                    objectName: "removeCurrentComputer"
                    Layout.fillWidth: true
                    symbol: "trash"
                    flatStyle: true
                    alignLeft: true
                    enabled: popup.machines.canChange
                    text: popup.labels.removeComputer
                    onClicked: removal.ask(popup.machines.current)
                }
                DeskButton {
                    objectName: "connectionInfo"
                    Layout.fillWidth: true
                    flatStyle: true
                    symbol: "info"
                    alignLeft: true
                    dropdown: true
                    text: popup.labels.connectionInfo
                    onClicked: popup.details = !popup.details
                }
                Caption {
                    objectName: "connectionAddress"
                    Layout.fillWidth: true
                    Layout.leftMargin: Skin.space.md
                    visible: popup.details
                    text: popup.relayOnly ? popup.labels.relayVia.replace("{address}", popup.address)
                        : popup.address
                    wrapMode: Text.WrapAnywhere
                    color: Skin.colors.soft
                }
                Separator {
                    Layout.fillWidth: true
                    Layout.margins: Skin.space.sm
                }
                Caption {
                    Layout.fillWidth: true
                    Layout.margins: Skin.space.md
                    visible: popup.machines.computers.length > 1
                    text: popup.labels.switchMachine
                    font.weight: Skin.text.strong
                }
                Repeater {
                    model: popup.machines.computers.filter(item => item.id !== popup.machines.current)
                    RowLayout {
                        id: row
                        required property var modelData
                        Layout.fillWidth: true
                        spacing: Skin.space.sm

                        MachineEntry {
                            number: row.modelData.id
                        }
                        DeskButton {
                            objectName: "removeComputer-" + row.modelData.id
                            symbol: "trash"
                            flatStyle: true
                            enabled: popup.machines.canChange
                            description: popup.labels.removeComputer
                            onClicked: removal.ask(row.modelData.id)
                        }
                    }
                }
                DeskButton {
                    objectName: "addComputer"
                    Layout.fillWidth: true
                    Layout.preferredHeight: Skin.sizes.menuItem
                    symbol: "plus"
                    flatStyle: true
                    alignLeft: true
                    text: popup.labels.connectAnother
                    ink: Skin.colors.accent
                    enabled: popup.machines.canChange
                    onClicked: popup.machines.add()
                }
                Caption {
                    Layout.fillWidth: true
                    Layout.margins: Skin.space.sm
                    visible: !!text
                    text: popup.machines.blocked || popup.machines.dictating ? popup.labels.switchBusy : ""
                    color: Skin.colors.muted
                    wrapMode: Text.Wrap
                }
            }
        }
    }
}
