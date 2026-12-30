pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"

SettingsDialog {
    id: form

    property var card: null
    property int port: 0
    property string choice: ""
    readonly property var declaration: card?.connection
    readonly property var secret: declaration?.secret
    readonly property var selection: declaration?.choice
    readonly property bool first: !!secret && !secret.set
    readonly property bool changedChoice: !!selection && form.choice !== selection.value

    objectName: "providerConnection"
    title: (first ? labels.prefAgentInstall : labels.prefAccess) + " · " + (card?.name || "")
    verb: labels.prefCredentialSave
    allowed: !!secret && (first ? !!key.text.trim() : !!key.text.trim() || changedChoice)

    function start(provider) {
        if (!provider.connection || pane.busy || visible) {
            return
        }

        port = pane.desk.port
        card = provider
        choice = selection?.value || ""
        open()
    }

    // Сохраняем только введённый ключ и выбранный регион. Снимок карточки
    // закрепляет форму на машине, а свежую декларацию перед записью проверяет Go.
    function submit(remove) {
        if (!visible || !secret || port !== pane.desk.port) {
            return
        }

        const input = {}
        if (!remove && key.text.trim()) {
            input[secret.env] = key.text.trim()
        }
        if (!remove && selection && (first || changedChoice)) {
            input[selection.env] = choice
        }

        const id = card.id
        const destination = port
        actions.run({
            resource: "providerCredentials",
            action: remove ? "remove" : "save",
            id,
            input
        }, reply => {
            if (!visible || destination !== pane.desk.port || card?.id !== id) {
                return
            }
            if (!reply.error) {
                pane.session.syncProviders()
                pane.desk.catalog.refreshModels()
                pane.desk.usageFeed.invalidateAccount(id)
                close()
            }
        })
    }

    onProceed: submit(false)
    onDismiss: close()
    onClosed: {
        key.clear()
        choice = ""
        card = null
        port = 0
    }

    body: [
        SettingsHint {
            text: form.labels.prefCredentialConnectNote
        },
        SettingsHint {
            visible: !!form.secret?.set
            text: form.secret?.inFile === true ? form.labels.prefCredentialStored
                : form.labels.prefCredentialExternal
        },
        SettingsCredential {
            id: key
            objectName: "providerConnectionKey"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            labels: form.labels
            placeholderText: form.labels.prefCredentialKey
            Accessible.name: placeholderText
        },
        Caption {
            visible: !!form.selection
            text: form.labels.prefCredentialRegion
        },
        Choice {
            objectName: "providerConnectionChoice"
            visible: !!form.selection
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            label: form.labels.prefCredentialRegion
            value: form.choice
            items: (form.selection?.options || []).map(option => ({
                id: option.value,
                label: (option.labelKey && form.labels[option.labelKey]) || option.label
            }))
            onPicked: id => form.choice = id
        },
        DeskButton {
            objectName: "providerConnectionRemove"
            visible: !!form.secret?.set && form.secret.inFile === true
            text: form.labels.prefCredentialRemove
            flatStyle: true
            onClicked: form.actions.ask(form.labels.prefCredentialRemove, form.labels.prefCredentialRemoveConfirm,
                form.labels.prefCredentialRemove, () => form.submit(true))
        }
    ]
}
