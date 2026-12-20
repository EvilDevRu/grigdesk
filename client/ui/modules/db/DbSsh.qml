pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

DbForm {
    id: view
    required property var pane
    readonly property var labels: pane.labels
    readonly property var db: pane.db
    readonly property var servers: pane.connections
    readonly property var server: servers.find(item => item.id === key)
    property string key: servers.length === 1 ? servers[0].id : ""
    property var probe: null
    property bool trusted: false
    readonly property bool changed: probe?.status === "changed"
    readonly property var current: probe?.current

    // Пароль можно передать только после проверки ключа выбранного сервера.
    // Даже при неуспешном входе повторная отправка потребует нового ввода.
    function login() {
        if (!server || !trusted || db.busy) {
            return
        }
        db.send("openSSH", {
            id: key,
            password: password.text
        })
        password.editor.clear()
    }

    Connections {
        target: view.db
        // Разрешаем ввод пароля по известному ключу или после успешного
        // решения. Новый и изменившийся ключи требуют участия человека.
        function onCompleted(kind, page) {
            if (kind === "probe") {
                view.probe = page.probe
                view.trusted = page.probe.status === "trusted"
            } else if (kind === "trust") {
                view.trusted = true
            }
        }
    }

    DbLabel {
        text: view.labels.dbSshServer
    }
    Choice {
        objectName: "db-ssh-connection"
        Layout.fillWidth: true
        visible: view.servers.length > 0
        items: view.servers.map(item => ({
            id: item.id,
            label: item.label + " · " + item.role + " · " + item.host + ":" + item.port
        }))
        label: view.labels.dbSshServer
        value: view.key
        onPicked: id => {
            view.probe = null
            view.trusted = false
            view.key = id
            password.editor.clear()
        }
    }
    DbText {
        text: !view.servers.length ? view.labels.dbNeedSsh : view.labels.dbSshSeparate
    }
    DbText {
        visible: !!view.server
        color: Skin.colors.ink
        text: view.server ? view.server.user + "@" + view.server.host + ":" + view.server.port : ""
    }
    DeskButton {
        objectName: "db-probe"
        Layout.fillWidth: true
        visible: !view.probe && !!view.server
        text: view.labels.dbCheckKey
        primary: true
        onClicked: view.db.send("probe", {id: view.key})
    }
    DbText {
        visible: !!view.probe
        text: view.trusted ? view.labels.dbTrusted
            : view.changed ? view.labels.dbChanged : view.labels.dbVerify
        color: view.trusted ? Skin.colors.ok : Skin.colors.pending
    }
    DbText {
        visible: view.changed
        text: view.labels.dbPrevious + "  " + (view.probe?.previous?.fingerprint || "")
    }
    DbText {
        visible: !!view.probe
        color: Skin.colors.ink
        text: view.current ? view.current.algorithm + "  " + view.current.fingerprint : ""
    }
    DeskButton {
        objectName: "db-trust"
        Layout.fillWidth: true
        visible: !!view.probe?.challengeId && !view.trusted
        text: view.changed ? view.labels.dbReplaceKey : view.labels.dbTrust
        ink: view.changed ? Skin.colors.warn : Skin.colors.accent
        onClicked: view.db.send("trust", {
            id: view.probe.challengeId,
            mode: view.changed ? "replace" : "trust"
        })
    }
    DbField {
        id: password
        labels: view.labels
        editor.objectName: "db-ssh-password"
        title: view.labels.dbSshPassword
        hint: view.labels.dbSessionOnly
        visible: view.trusted && !view.db.demo
        secret: true
        onAccepted: view.login()
    }
    DeskButton {
        objectName: "db-login-ssh"
        visible: view.trusted
        Layout.fillWidth: true
        primary: true
        text: view.labels.dbOpenSsh
        onClicked: view.login()
    }
    DeskButton {
        Layout.fillWidth: true
        text: view.labels.cancel
        onClicked: view.pane.navigateBack()
    }
}
