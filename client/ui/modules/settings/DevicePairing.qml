pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"

SettingsDialog {
    id: wizard
    property var addresses: []
    property string payload: ""
    property double expires: 0
    property int seconds: 0
    property bool copied: false

    title: labels.prefPairDevice
    verb: payload ? copied ? labels.copied : labels.copy : labels.prefPairRequest
    reject: payload ? labels.prefDone : labels.cancel
    allowed: payload ? seconds > 0 : !!name.text.trim() && !!address.text.trim()
    onDismiss: close()

    // При каждом открытии заново выбираем адрес действующего входа.
    // Шаблон всех сетей не является адресом для подключения клиента.
    function start(listener) {
        payload = ""
        name.clear()
        addresses = (listener?.addresses || []).filter(item => !item.startsWith("0.0.0.0:"))
        address.text = listener?.address || (addresses.length === 1 ? addresses[0] : "")
        open()
        name.forceActiveFocus()
    }

    // Одноразовая строка находится только в диалоге, в буфер попадает
    // по отдельному нажатию. При закрытии окно забывает её независимо от срока.
    onProceed: {
        if (payload) {
            if (expires > Date.now()) {
                actions.reader.copy(payload)
                copied = true
            }
            return
        }
        actions.run({
            resource: "devices",
            action: "pair",
            input: {name: name.text.trim(), address: address.text.trim()}
        }, reply => {
            if (!reply.error) {
                expires = Date.now() + reply.info.expiresInMs
                seconds = Math.ceil(reply.info.expiresInMs / 1000)
                payload = reply.info.text
            }
        })
    }

    onClosed: {
        payload = ""
        copied = false
        expires = 0
        if (pane.session.opened) {
            pane.session.load("devices", "", true)
        }
    }

    Timer {
        repeat: true
        interval: 1000
        running: wizard.visible && !!wizard.payload
        onTriggered: {
            wizard.seconds = Math.ceil((wizard.expires - Date.now()) / 1000)
            if (wizard.seconds <= 0) {
                wizard.payload = ""
                wizard.copied = false
                wizard.actions.error = "pairExpired"
            }
        }
    }

    body: [
        Caption {
            Layout.fillWidth: true
            visible: !wizard.payload
            text: wizard.labels.prefPairDeviceName
        },
        Search {
            id: name
            objectName: "settingsPairName"
            Layout.fillWidth: true
            visible: !wizard.payload
            searchIcon: false
            clearLabel: wizard.labels.clear
            maximumLength: 40
            placeholderText: wizard.labels.prefPairDeviceName
        },
        Caption {
            Layout.fillWidth: true
            text: wizard.labels.prefServerAddress
        },
        Choice {
            Layout.fillWidth: true
            visible: !wizard.payload && wizard.addresses.length > 1
            label: wizard.labels.prefServerAddress
            items: wizard.pane.book.options(wizard.addresses)
            value: address.text
            onPicked: id => address.text = id
        },
        Search {
            id: address
            objectName: "settingsPairAddress"
            Layout.fillWidth: true
            readOnly: !!wizard.payload
            searchIcon: false
            clearLabel: wizard.labels.clear
            placeholderText: wizard.labels.prefServerAddress
        },
        SettingsHint {
            symbol: "lock"
            title: wizard.payload ? wizard.labels.prefPairExpires.replace("{time}",
                Math.floor(wizard.seconds / 60) + ":" + String(wizard.seconds % 60).padStart(2, "0"))
                : wizard.labels.prefImmediate
            text: wizard.payload ? wizard.labels.prefPairSecret : wizard.labels.prefDeviceAccess
        }
    ]
}
