pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: view
    required property var pane
    readonly property var labels: pane.labels
    readonly property var desk: pane.desk
    readonly property var session: pane.session
    readonly property var list: devices.page.info
    readonly property var listener: list?.listener
    readonly property var direct: session.page("direct")
    readonly property bool small: width < Skin.limits.boardCompact
    readonly property bool local: desk.port > 0
    readonly property bool demo: desk.port === 0

    spacing: Skin.space.lg

    // Удалённое устройство не может отозвать собственный доступ. Операция
    // меняет подключение сразу, поэтому не смешивается с черновиком формы.
    function revoke(item) {
        const query = {
            resource: "devices",
            action: "revoke",
            target: item.id
        }
        pane.actions.ask(labels.prefRevoke + " · " + item.name, labels.prefRevokeHint,
            labels.prefRevoke, () => {
                pane.actions.run(query, () => devices.refresh())
            })
    }

    SettingsCard {
        visible: view.pane.tab === 0
        SettingsDetail {
            title: view.labels.prefThisServer
            value: view.pane.machine
        }
        SettingsDetail {
            title: view.labels.prefStatus
            value: view.demo ? view.labels.prefDemo : view.desk.connected ? view.labels.onlineState
                : view.labels.offlineState
            ink: view.desk.connected ? Skin.colors.ok : Skin.colors.warn
        }
        SettingsDetail {
            visible: !!value
            title: view.labels.prefServerAddress
            value: view.desk.machines?.computer(view.desk.machines.current)?.address || ""
        }
        SettingsDetail {
            title: view.labels.prefOtherMachines
            visible: !!view.desk.machines
            value: String(view.desk.machines?.computers.length || 0)
        }
        Separator { Layout.fillWidth: true }
        DeskButton {
            objectName: "settingsComputers"
            text: view.labels.prefSelectMachine
            symbol: "server"
            Layout.maximumWidth: view.width - Skin.space.gutter
            enabled: !!view.desk.machines && !view.session.dirty
            onClicked: view.desk.chooseComputer()
        }
        Caption {
            visible: view.session.dirty || !view.desk.machines
            Layout.fillWidth: true
            wrapMode: Text.Wrap
            color: Skin.colors.muted
            text: view.demo ? view.labels.settingsDemoOnly : view.labels.prefMachineHint
        }
    }
    SettingsResource {
        id: devices
        pane: view.pane
        requested: view.pane.tab === 1
        resource: "devices"
    }
    ColumnLayout {
        visible: view.pane.tab === 1 && devices.ready
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        spacing: Skin.space.lg
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.md
            DeskButton {
                objectName: "pairDevice"
                primary: true
                enabled: !view.demo && view.listener?.state === "online"
                text: view.labels.prefPairDevice
                symbol: "plus"
                onClicked: pairing.start(view.listener)
            }
            Item { Layout.fillWidth: true }
            DeskButton {
                symbol: "refresh"
                description: view.labels.prefRefresh
                flatStyle: true
                enabled: !devices.loading
                onClicked: devices.refresh()
            }
        }
        SettingsHint {
            visible: view.listener?.state !== "online"
            text: view.demo ? view.labels.settingsDemoOnly : view.labels.settingsListenerOff
        }
        SettingsHint {
            visible: !view.list?.devices?.length
            text: view.labels.prefNoDevices
            subtle: true
        }
        Repeater {
            model: view.list?.devices || []
            SettingsCard {
                id: card
                required property var modelData
                readonly property bool current: modelData.id === view.list?.currentDeviceId
                readonly property bool revoked: !!modelData.revokedAt

                RowLayout {
                    Layout.fillWidth: true
                    spacing: Skin.space.lg
                    Glyph {
                        name: "server"
                        ink: card.revoked ? Skin.colors.muted : Skin.colors.accent
                    }
                    ColumnLayout {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        spacing: Skin.space.xs
                        Caption {
                            Layout.fillWidth: true
                            text: card.modelData.name
                            font.pixelSize: Skin.text.label
                            font.weight: Skin.text.strong
                            wrapMode: Text.Wrap
                        }
                        Caption {
                            Layout.fillWidth: true
                            text: card.revoked ? view.labels.prefRevoked
                                : card.current ? view.labels.prefCurrentDevice
                                : card.modelData.lastSeenAt ? view.labels.prefLastSeen + " · "
                                    + new Date(card.modelData.lastSeenAt).toLocaleString()
                                : view.labels.prefReady
                            color: card.current ? Skin.colors.ok : Skin.colors.muted
                            wrapMode: Text.Wrap
                        }
                    }
                    DeskButton {
                        objectName: "revoke-" + card.modelData.id
                        visible: !card.current && !card.revoked
                        enabled: !view.demo
                        symbol: "trash"
                        description: view.labels.prefRevoke
                        text: view.small ? "" : description
                        flatStyle: true
                        onClicked: view.revoke(card.modelData)
                    }
                }
            }
        }
    }
    ColumnLayout {
        visible: view.pane.tab === 2 && view.session.ready("direct")
        Layout.fillWidth: true
        spacing: Skin.space.md
        SettingsDetail {
            title: view.labels.prefCurrent
            value: view.direct.info?.addresses?.join(", ") || view.labels.prefDisabled
        }
        SettingsHint {
            ink: Skin.colors.pending
            text: !view.local ? view.labels.prefLocalOnly
                : !view.direct.values ? view.labels.prefComplexAddress
                : !view.direct.items?.length ? view.labels.prefNoNetwork : view.labels.prefDirectCheck
        }
    }

    DevicePairing {
        id: pairing
        pane: view.pane
    }
}
