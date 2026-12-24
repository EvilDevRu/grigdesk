pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Dialogs
import QtQuick.Layouts
import "../components"
import "../state"
import "../theme"

ColumnLayout {
    id: form
    objectName: "relayForm"

    required property RelaySetup flow
    required property var labels
    property bool useKey: false
    property bool advanced: false
    property string restoreId: ""
    property url keyFile
    readonly property bool locked: flow.phase === "awaiting_credentials"
    readonly property bool ready: useKey ? !!keyFile.toString() : password.length > 0
    readonly property bool valid: ready && (locked || (host.text.trim().length > 0
        && sshPort.acceptableInput && publicPort.acceptableInput))

    spacing: Skin.space.md
    enabled: !flow.busy

    // При повторном вводе восстанавливаем только открытые параметры.
    // Данные входа в любом случае запрашиваем заново.
    function edit(previous) {
        useKey = false
        restoreId = previous?.mode === "restore" ? previous.relayId : ""
        host.text = previous ? previous.ssh.user + "@" + previous.ssh.host : ""
        sshPort.text = String(previous?.ssh.port || 22)
        const busy = previous?.error?.code === "relay_port_busy"
        publicPort.text = busy && previous["public"].port === 443 ? "8443"
            : String(previous ? previous["public"].port : 443)
        address.text = previous && previous["public"].host !== previous.ssh.host
            ? previous["public"].host : ""
        advanced = !!previous
        if (busy) {
            publicPort.forceActiveFocus()
            publicPort.selectAll()
        } else {
            host.forceActiveFocus()
        }
    }

    function forget() {
        password.text = ""
        keyFile = ""
        if (picker.visible) {
            picker.close()
        }
    }

    // До проверки SSH через обычную очередь идут только адреса.
    // Повторный вход на том же шаге не создаёт ещё одно задание.
    function proceed() {
        if (!valid || flow.busy) {
            return
        }
        if (locked) {
            flow.login(password.text, useKey ? keyFile.toString() : "")
        } else {
            flow.send("create", {
                relayId: restoreId,
                ssh: {host: host.text.trim(), port: Number(sshPort.text)},
                "public": {host: address.text.trim(), port: Number(publicPort.text)}
            })
        }
    }

    Connections {
        target: form.flow
        function onEditRequested(previous) {
            form.edit(previous)
        }
        function onClearSecret() {
            form.forget()
        }
        function onSubmitSecret() {
            if (form.ready) {
                form.proceed()
            }
        }
    }

    component Field: Search {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        clearLabel: form.labels.clear
        searchIcon: false
        inputMethodHints: Qt.ImhNoPredictiveText | Qt.ImhNoAutoUppercase
    }

    component Port: Field {
        maximumLength: 5
        inputMethodHints: Qt.ImhDigitsOnly
        validator: IntValidator {
            bottom: 1
            top: 65535
        }
        invalid: !acceptableInput
    }

    Caption {
        visible: !form.locked
        text: form.labels.relayHost
        color: Skin.colors.soft
    }
    Field {
        id: host
        objectName: "relayHost"
        visible: !form.locked
        maximumLength: 286
        placeholderText: form.labels.relayHostHint
        onAccepted: password.forceActiveFocus()
    }

    RowLayout {
        Layout.fillWidth: true
        spacing: Skin.space.md
        DeskButton {
            objectName: "relayByPassword"
            text: form.labels.sshPassword
            flatStyle: true
            tabStyle: true
            selected: !form.useKey
            onClicked: form.useKey = false
        }
        DeskButton {
            objectName: "relayByKey"
            text: form.labels.relayKey
            flatStyle: true
            tabStyle: true
            selected: form.useKey
            onClicked: form.useKey = true
        }
        Item {
            Layout.fillWidth: true
        }
    }
    onUseKeyChanged: forget()

    DeskButton {
        objectName: "relaySelectKey"
        visible: form.useKey
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        text: form.keyFile.toString().split("/").pop() || form.labels.relayChooseFile
        symbol: "key"
        onClicked: picker.open()
    }
    FileDialog {
        id: picker
        title: form.labels.relayChooseFile
        fileMode: FileDialog.OpenFile
        onAccepted: {
            if (form.visible && form.useKey) {
                form.keyFile = selectedFile
            }
        }
    }
    Field {
        id: password
        objectName: "relayPassword"
        placeholderText: form.useKey ? form.labels.relayKeyPassword : form.labels.relayPasswordHint
        echoMode: TextInput.Password
        maximumLength: 16384
        inputMethodHints: Qt.ImhHiddenText | Qt.ImhSensitiveData | Qt.ImhNoPredictiveText
            | Qt.ImhNoAutoUppercase
        onAccepted: form.proceed()
    }
    DeskButton {
        objectName: "relayAdvanced"
        visible: !form.locked
        Layout.fillWidth: true
        flatStyle: true
        selected: form.advanced
        text: form.labels.relayAdvanced
        contentItem: RowLayout {
            spacing: Skin.space.md
            Glyph {
                name: "arrow"
                rotation: form.advanced ? 0 : -90
                size: Skin.sizes.iconSmall
                ink: Skin.colors.muted
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: form.labels.relayAdvanced
                color: Skin.colors.soft
            }
            Caption {
                text: sshPort.text + " / " + publicPort.text
                color: Skin.colors.muted
                font.pixelSize: Skin.text.caption
            }
        }
        onClicked: form.advanced = !form.advanced
    }

    GridLayout {
        visible: form.advanced && !form.locked
        Layout.fillWidth: true
        columns: 2
        columnSpacing: Skin.space.md
        rowSpacing: Skin.space.sm

        Caption {
            Layout.fillWidth: true
            text: form.labels.relaySSHPort
            color: Skin.colors.soft
        }
        Caption {
            Layout.fillWidth: true
            text: form.labels.relayPort
            color: Skin.colors.soft
        }
        Port {
            id: sshPort
            objectName: "relaySSHPort"
            Accessible.name: form.labels.relaySSHPort
            text: "22"
        }
        Port {
            id: publicPort
            objectName: "relayPort"
            Accessible.name: form.labels.relayPort
            text: "443"
        }
        Caption {
            Layout.columnSpan: 2
            text: form.labels.relayPublic
            color: Skin.colors.soft
        }
        Field {
            id: address
            objectName: "relayPublic"
            Layout.columnSpan: 2
            placeholderText: form.labels.relaySame
            maximumLength: 253
        }
    }

    Separator {
        Layout.fillWidth: true
    }
    Caption {
        objectName: "relayNetworkNote"
        visible: !form.locked
        Layout.fillWidth: true
        text: form.labels.relayNetworkNote
        wrapMode: Text.Wrap
        elide: Text.ElideNone
        color: Skin.colors.soft
        font.pixelSize: Skin.text.caption
    }
    Caption {
        Layout.fillWidth: true
        text: form.useKey ? form.labels.relayKeyNote : form.labels.relayPasswordNote
        wrapMode: Text.Wrap
        elide: Text.ElideNone
        color: Skin.colors.muted
        font.pixelSize: Skin.text.caption
    }
    DeskButton {
        objectName: "relayProceed"
        Layout.fillWidth: true
        enabled: form.valid
        primary: true
        text: form.flow.busy ? form.labels.relayProbe : form.labels.relayAccess
        onClicked: form.proceed()
    }
}
