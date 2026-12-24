pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../components"
import "../state"
import "../theme"

ColumnLayout {
    id: list

    required property RelaySetup flow
    required property var labels

    spacing: Skin.space.md

    // Активные задания доступны и после закрытия окна. Запросить у сервера
    // новый снимок нужно до повторного ввода пароля или подтверждения плана.
    Repeater {
        model: list.flow.jobs
        DeskButton {
            required property var modelData
            required property int index

            objectName: "relayJob-" + index
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            symbol: "clock"
            alignLeft: true
            text: list.labels.relayResume + " · " + modelData.ssh.host + ":" + modelData["public"].port
            onClicked: list.flow.resume(modelData)
        }
    }

    Repeater {
        model: list.flow.listedRelays
        ColumnLayout {
            id: row
            required property var modelData
            required property int index

            Layout.fillWidth: true
            spacing: Skin.space.sm

            RowLayout {
                Layout.fillWidth: true
                spacing: Skin.space.md

                Dot {
                    color: row.modelData.available ? Skin.colors.ok : Skin.colors.warn
                }
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: row.modelData.host + ":" + row.modelData.port
                    font.weight: Skin.text.strong
                    wrapMode: Text.WrapAnywhere
                }
            }
            Caption {
                objectName: "relayState-" + row.index
                Layout.fillWidth: true
                visible: !row.modelData.available
                text: row.modelData.link.state === "waiting_vpn" ? list.labels.relayVpnHint
                    : row.modelData.link.compatibility === "unsupported" ? list.labels.relayUnsupported
                        : list.labels.relayOffline
                color: Skin.colors.warn
                wrapMode: Text.Wrap
            }
            DeskButton {
                objectName: "relayInvite-" + row.index
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                visible: row.modelData.available
                text: list.labels.relayUse
                symbol: "phone"
                primary: true
                onClicked: list.flow.inviteRequested(row.modelData.id)
            }
            DeskButton {
                objectName: "relayDisconnect-" + row.index
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: list.labels.relayDisconnect
                ink: Skin.colors.accent
                flatStyle: true
                onClicked: list.flow.askDisconnect(row.modelData)
            }
            Separator {
                Layout.fillWidth: true
                Layout.margins: Skin.space.xs
            }
        }
    }
    DeskButton {
        objectName: "relayNew"
        Layout.fillWidth: true
        text: list.labels.relayInstall
        symbol: "plus"
        onClicked: list.flow.edit()
    }
    DeskButton {
        objectName: "relayRefresh"
        Layout.fillWidth: true
        text: list.labels.relayRefresh
        symbol: "refresh"
        flatStyle: true
        onClicked: list.flow.open()
    }
}
