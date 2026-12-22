pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../state"

SettingsDialog {
    id: wizard

    title: labels.prefPairDevice
    verb: code.available ? code.copied ? labels.copied : labels.copy : labels.prefPairRequest
    reject: code.available ? labels.prefDone : labels.cancel
    allowed: code.available || form.ready
    onDismiss: close()

    // Вызов из настроек использует их очередь и правила закрытия.
    // Имя и адрес принадлежат только текущему открытию формы.
    function start(listener) {
        form.start(listener)
        open()
        form.focusName()
    }

    onProceed: {
        if (code.available) {
            code.copy()
            return
        }
        actions.run({
            resource: "devices",
            action: "pair",
            input: form.input
        }, reply => {
            if (!reply.error && wizard.visible) {
                code.show(reply.info)
            }
        })
    }

    onClosed: {
        code.clear()
        if (pane.session.opened) {
            pane.session.load("devices", "", true)
        }
    }

    PairingCode {
        id: code
        reader: wizard.actions.reader
        onExpired: wizard.actions.error = "pairExpired"
    }

    body: [
        ComputerInviteForm {
            id: form
            Layout.fillWidth: true
            labels: wizard.labels
            issued: code.available
        },
        SettingsHint {
            symbol: "lock"
            title: code.available ? wizard.labels.prefPairExpires.replace("{time}", code.remaining)
                : wizard.labels.prefImmediate
            text: code.available ? wizard.labels.prefPairSecret : wizard.labels.prefDeviceAccess
        }
    ]
}
