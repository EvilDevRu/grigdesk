pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: login
    required property var pane
    required property var profile
    readonly property var labels: pane.labels
    readonly property var ssh: pane.ssh
    readonly property var check: ssh.check
    readonly property bool trusted: check?.status === "trusted"
    readonly property bool changed: check?.status === "changed"
    readonly property bool authenticating: ssh.request?.kind === "open"
    readonly property bool canOpen: trusted && (!ssh.localMode || !!password.text) && !ssh.busy
    property bool details: false

    spacing: Skin.space.md

    /**
     * Храним секрет только в поле до явного входа. На проверку, доверие
     * и замену ключа он не передаётся, в деморежиме поле вообще скрыто.
     */
    function connectNow() {
        if (canOpen) {
            pane.forceActiveFocus()
            ssh.perform("open", {profile: profile, check: check}, password.text)
            password.clear()
        }
    }

    RowLayout {
        Layout.fillWidth: true
        Layout.topMargin: Skin.space.sm
        spacing: Skin.space.sm
        Glyph {
            name: "shield"
            size: Skin.sizes.iconSmall
            ink: login.trusted ? Skin.colors.ok : login.changed ? Skin.colors.warn : Skin.colors.pending
        }
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: login.trusted ? login.labels.sshTrusted : login.changed ? login.labels.sshChanged
                : login.check ? login.labels.sshUnknown : login.ssh.busy
                    ? login.labels.sshChecking : login.labels.sshUnverified
            color: login.changed ? Skin.colors.warn : Skin.colors.soft
            font.pixelSize: Skin.text.caption
            wrapMode: Text.Wrap
            elide: Text.ElideNone
        }
        DeskButton {
            objectName: "ssh-key-info"
            visible: login.trusted
            selected: login.details
            symbol: "info"
            flatStyle: true
            description: login.labels.sshFingerprint
            onClicked: login.details = !login.details
        }
        DeskButton {
            objectName: "ssh-edit"
            symbol: "edit"
            enabled: !login.ssh.busy
            flatStyle: true
            description: login.labels.sshEdit
            onClicked: login.pane.edit(login.profile)
        }
    }
    Caption {
        visible: !!login.check && (!login.trusted || login.details)
        Layout.fillWidth: true
        text: login.pane.address(login.profile)
        font.weight: Skin.text.strong
        wrapMode: Text.WrapAnywhere
        elide: Text.ElideNone
    }
    Caption {
        visible: !!login.check && !login.trusted
        Layout.fillWidth: true
        text: login.changed ? login.labels.sshChangedHint : login.labels.sshVerifyHint
        font.pixelSize: Skin.text.caption
        color: login.changed ? Skin.colors.warn : Skin.colors.soft
        wrapMode: Text.Wrap
        elide: Text.ElideNone
    }
    Fingerprint {
        objectName: "ssh-old-key"
        visible: login.changed
        title: login.labels.sshPrevious
        value: login.check?.previous
    }
    Fingerprint {
        objectName: "ssh-current-key"
        visible: !!login.check && (!login.trusted || login.details)
        title: login.labels.sshCurrentKey
        value: login.check?.current
    }
    StateMessage {
        Layout.fillWidth: true
        visible: !!login.ssh.issue
        labels: login.labels
        failure: login.ssh.issue
    }
    DeskButton {
        objectName: "ssh-probe"
        Layout.fillWidth: true
        visible: !login.check && !login.ssh.busy
        text: login.labels.sshProbe
        onClicked: login.ssh.probe(login.profile)
    }
    DeskButton {
        objectName: "ssh-trust"
        Layout.fillWidth: true
        visible: !!login.check && !login.trusted
        enabled: !login.ssh.busy
        text: login.changed ? login.labels.sshReplace : login.labels.sshTrust
        ink: login.changed ? Skin.colors.warn : Skin.colors.accent
        onClicked: login.ssh.perform(login.changed ? "replace" : "trust", {
            profile: login.profile,
            check: login.check
        })
    }
    DeskButton {
        visible: !!login.check && !login.trusted
        Layout.fillWidth: true
        enabled: !login.ssh.busy
        text: login.labels.cancel
        flatStyle: true
        onClicked: login.ssh.cancelLogin()
    }
    RowLayout {
        Layout.fillWidth: true
        visible: login.trusted && login.ssh.localMode
        Caption {
            text: login.labels.sshPassword
            font.pixelSize: Skin.text.caption
        }
        Caption {
            Layout.fillWidth: true
            horizontalAlignment: Text.AlignRight
            text: login.labels.sshTransient
            font.pixelSize: Skin.text.meta
            color: Skin.colors.muted
        }
    }
    Search {
        id: password
        objectName: "ssh-password"
        visible: login.trusted && login.ssh.localMode
        Layout.fillWidth: true
        searchIcon: false
        enabled: !login.ssh.busy
        clearLabel: login.labels.clear
        placeholderText: login.labels.sshPassword
        echoMode: TextInput.Password
        passwordMaskDelay: 0
        maximumLength: 16384
        inputMethodHints: Qt.ImhHiddenText | Qt.ImhNoPredictiveText | Qt.ImhSensitiveData
        onAccepted: login.connectNow()
        onVisibleChanged: {
            if (!visible) {
                clear()
            }
        }
    }
    Caption {
        Layout.fillWidth: true
        visible: login.trusted && !login.ssh.localMode
        text: login.labels.sshDemo
        color: Skin.colors.muted
        font.pixelSize: Skin.text.caption
        wrapMode: Text.Wrap
        elide: Text.ElideNone
    }
    DeskButton {
        objectName: "ssh-connect"
        Layout.fillWidth: true
        visible: login.trusted
        primary: true
        enabled: login.canOpen
        text: login.authenticating ? login.labels.sshOpening
            : login.labels.sshConnect.replace("{role}", () => login.profile.role.toUpperCase())
        onClicked: login.connectNow()
    }
    Item {
        implicitHeight: Skin.space.xs
    }

    component Fingerprint: Caption {
        required property string title
        required property var value
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        text: value ? title + " · " + value.algorithm + "\n" + value.fingerprint : ""
        wrapMode: Text.WrapAnywhere
        elide: Text.ElideNone
        font.pixelSize: Skin.text.caption
        font.family: Skin.text.mono
    }
}
