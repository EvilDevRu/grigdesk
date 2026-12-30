pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

DbForm {
    id: view
    required property var pane
    readonly property var db: pane.db
    readonly property var labels: pane.labels
    readonly property var profileData: pane.profile
    readonly property bool editing: pane.screen === "edit"
    readonly property var driver: db.engine(form.engine)
    readonly property bool routed: form.via === "ssh"
    readonly property bool supported: !!driver && !driver.restart
        && (!routed || driver.capabilities.ssh !== false)
    readonly property bool valid: !!name.text.trim() && !!form.projectId && !!address.text.trim()
        && !!user.text.trim() && Number(port.text) > 0 && Number(port.text) <= 65535
    readonly property bool mainTab: editing && !sshTab
    readonly property bool checkAvailable: !editing && supported && !!driver?.capabilities.probe
    property bool sshTab: false
    property string checked: ""
    property var form: Object.assign({}, profileData)

    function setField(key, value) {
        const next = Object.assign({}, form)
        next[key] = value
        form = next
    }

    function focusPassword() {
        if (secret.visible && secret.enabled && !Skin.touch) {
            secret.editor.forceActiveFocus()
        }
    }

    /**
     * Порт меняется вместе с движком только при исходном значении по умолчанию.
     * Ручная настройка порта не теряется при выборе другого драйвера.
     */
    function chooseDriver(id) {
        const original = driver?.capabilities.defaultPort
        const next = db.engine(id)
        if (!port.text || Number(port.text) === original) {
            port.text = String(next?.capabilities.defaultPort || "")
        }
        setField("engine", id)
    }

    /**
     * Сохранение и подключение разделены. Закрытие формы, ошибка или повторный
     * вход не восстанавливают пароль в поле и не отправляют его с профилем.
     */
    function submit() {
        if (!commit.enabled || db.busy) {
            return
        }
        checked = ""
        if (!editing) {
            db.send("open", {
                id: profileData.id,
                password: secret.text,
                tunnel: routed ? pane.tunnel : ""
            })
            secret.editor.clear()
            return
        }

        const profile = Object.assign({}, form, {
            label: name.text.trim(),
            host: address.text.trim(),
            port: Number(port.text),
            user: user.text.trim(),
            database: databaseName.text.trim()
        })
        db.send("save", {profile: profile})
    }

    /**
     * Проверку запускаем только по сохранённому адресу. Для открытия
     * туннеля пароль базы не нужен, а после пробы самой БД он удаляется.
     */
    function check(tunnelOnly) {
        if (!checkAvailable || !commit.enabled || db.busy) {
            return
        }
        const target = {
            id: profileData.id,
            tunnel: routed ? pane.tunnel : ""
        }
        checked = ""
        if (tunnelOnly) {
            db.send("testTunnel", target)
        } else {
            db.send("testDB", Object.assign(target, { password: secret.text }))
            secret.editor.clear()
        }
    }

    Connections {
        target: view.db
        function onCompleted(kind, data) {
            if (kind === "testDB" || kind === "testTunnel") {
                view.checked = data.state
            }
        }
    }

    // Редактор и экран входа делят один компонент. После изменения хоста
    // или туннеля нельзя использовать пароль, введённый для другого адреса.
    onEditingChanged: {
        sshTab = false
        checked = ""
        secret?.editor?.clear()
    }
    Connections {
        target: view.pane
        function onTunnelChanged() {
            view.checked = ""
            secret.editor.clear()
        }
    }

    onProfileDataChanged: {
        if (profileData) {
            checked = ""
            form = Object.assign({}, profileData)
            secret?.editor?.clear()
        }
    }

    RowLayout {
        visible: !view.editing
        DbCard {
            objectName: "db-profile"
            entry: view.profileData
            db: view.db
            Layout.fillWidth: true
            editable: true
            compact: true
            onEdit: view.pane.edit(view.profileData)
            onClicked: view.pane.edit(view.profileData)
        }
    }
    RowLayout {
        visible: view.editing
        spacing: Skin.space.xs
        DeskButton {
            objectName: "db-tab-main"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            tabStyle: true
            flatStyle: true
            text: view.labels.dbMain
            selected: !view.sshTab
            onClicked: view.sshTab = false
        }
        DeskButton {
            objectName: "db-tab-ssh"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            tabStyle: true
            flatStyle: true
            text: view.labels.dbSshTitle + (view.routed ? " · " + view.labels.dbOn : "")
            selected: view.sshTab
            onClicked: view.sshTab = true
        }
    }
    DbText {
        visible: !view.editing && view.supported
        text: view.db.info(view.form) + "\n" + view.form.user + "@" + view.form.host + ":" + view.form.port
            + (view.form.database ? "/" + view.form.database : "")
    }
    ColumnLayout {
        visible: view.mainTab
        spacing: Skin.space.sm
        DbLabel {
            text: view.labels.project
        }
        Choice {
            objectName: "db-project"
            label: view.labels.project
            Layout.fillWidth: true
            items: view.pane.projects.map(p => ({
                id: p.id,
                label: view.db.project(p.id)
            }))
            value: view.form.projectId
            onPicked: id => view.setField("projectId", id)
        }
    }
    DbField {
        id: name
        visible: view.mainTab
        labels: view.labels
        title: view.labels.dbLabel
        editor.objectName: "db-label"
        text: view.profileData.label
    }
    ColumnLayout {
        spacing: Skin.space.sm
        visible: view.mainTab
        DbLabel {
            text: view.labels.dbDriver
        }
        RowLayout {
            Choice {
                objectName: "db-engine"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                label: view.labels.dbDriver
                value: view.form.engine
                items: view.db.engines.map(e => ({
                    id: e.id,
                    label: e.label
                }))
                onPicked: id => view.chooseDriver(id)
            }
            DeskButton {
                symbol: "cube"
                description: view.labels.dbDrivers
                onClicked: {
                    view.pane.profile = Object.assign({}, view.form, {
                        label: name.text,
                        host: address.text,
                        port: port.text,
                        user: user.text,
                        database: databaseName.text
                    })
                    view.pane.drivers()
                }
            }
        }
    }
    ColumnLayout {
        spacing: Skin.space.sm
        visible: view.editing && view.sshTab
        DbLabel {
            text: view.labels.dbMethod
        }
        RowLayout {
            spacing: Skin.space.xs
            DeskButton {
                objectName: "db-direct"
                Layout.preferredWidth: 1
                Layout.fillWidth: true
                text: view.labels.dbDirect
                selected: !view.routed
                onClicked: view.setField("via", "direct")
            }
            DeskButton {
                objectName: "db-ssh"
                Layout.preferredWidth: 1
                Layout.fillWidth: true
                text: view.labels.dbVia
                selected: view.routed
                enabled: view.driver?.capabilities.ssh !== false
                onClicked: view.setField("via", "ssh")
            }
        }
    }
    DbText {
        visible: view.editing && view.sshTab && view.routed
        text: view.labels.dbRemoteHost + " · " + (address.text || "…") + ":" + port.text
    }
    DbText {
        visible: view.editing && view.sshTab
        text: view.labels.dbTunnelInfo + " " + view.labels.dbSshSeparate
    }
    ColumnLayout {
        visible: !view.editing && view.routed
        spacing: Skin.space.sm
        DbLabel {
            text: view.labels.dbTunnel
        }
        Choice {
            objectName: "db-tunnel"
            Layout.fillWidth: true
            visible: !!view.pane.tunnels.length
            label: view.labels.dbTunnel
            value: view.pane.tunnel
            items: view.pane.tunnels.map((t, i) => ({
                id: t.id,
                label: (i + 1) + ". " + t.label + " · " + t.role + " · " + t.host + ":" + t.port
            }))
            onPicked: id => view.pane.tunnel = id
        }
        DbText {
            visible: !view.pane.tunnel
            text: view.pane.tunnels.length ? view.labels.dbChooseTunnel : view.labels.dbNoTunnel
        }
        RowLayout {
            DeskButton {
                objectName: "db-open-ssh"
                symbol: "plus"
                text: view.labels.dbOpenSsh
                ink: Skin.colors.accent
                flatStyle: true
                onClicked: view.pane.go("ssh")
            }
            Item {
                Layout.fillWidth: true
            }
            DeskButton {
                objectName: "db-stop-ssh"
                visible: !!view.pane.tunnel
                text: view.labels.dbStopSsh
                ink: Skin.colors.warn
                flatStyle: true
                onClicked: view.pane.go("stopSSH")
            }
        }
    }
    RowLayout {
        visible: view.mainTab
        spacing: Skin.space.md
        DbField {
            id: address
            labels: view.labels
            title: view.routed ? view.labels.dbRemoteHost : view.labels.dbHost
            text: view.profileData.host
            editor.objectName: "db-host"
            Layout.minimumWidth: 0
        }
        DbField {
            id: port
            labels: view.labels
            title: view.labels.dbPort
            text: String(view.profileData.port || "")
            editor.objectName: "db-port"
            editor.inputMethodHints: Qt.ImhDigitsOnly
            editor.validator: IntValidator {
                bottom: 1
                top: 65535
            }
            Layout.preferredWidth: Skin.sizes.field * 2 + Skin.space.lg
            Layout.fillWidth: false
        }
    }
    RowLayout {
        visible: view.mainTab
        spacing: Skin.space.md
        DbField {
            id: databaseName
            labels: view.labels
            title: view.labels.dbDatabase
            text: view.profileData.database
            hint: "—"
            editor.objectName: "db-name"
            Layout.preferredWidth: 1
            Layout.minimumWidth: 0
        }
        DbField {
            id: user
            labels: view.labels
            title: view.labels.dbUser
            text: view.profileData.user
            editor.objectName: "db-user"
            Layout.preferredWidth: 1
            Layout.minimumWidth: 0
        }
    }
    RowLayout {
        visible: view.mainTab
        Caption {
            Layout.fillWidth: true
            text: view.labels.read
        }
        DeskToggle {
            objectName: "db-read"
            label: view.labels.read
            checked: view.form.role === "read"
            onClicked: view.setField("role", checked ? "write" : "read")
        }
    }
    RowLayout {
        visible: view.mainTab
        Caption {
            Layout.fillWidth: true
            color: view.form.prod ? Skin.colors.warn : Skin.colors.ink
            text: view.labels.dbProd
        }
        DeskToggle {
            objectName: "db-prod"
            label: view.labels.dbProd
            checked: !!view.form.prod
            onClicked: view.setField("prod", !checked)
        }
    }
    DeskButton {
        objectName: "db-test-tunnel"
        visible: view.checkAvailable && view.routed
        enabled: !!view.pane.tunnel
        Layout.fillWidth: true
        symbol: "ssh"
        text: view.labels.dbTestTunnel
        onClicked: view.check(true)
    }
    DbField {
        id: secret
        labels: view.labels
        title: view.labels.dbPassword
        editor.objectName: "db-password"
        hint: view.labels.dbSessionOnly
        visible: !view.editing && !view.db.demo
        secret: true
        Component.onCompleted: Qt.callLater(view.focusPassword)
        onVisibleChanged: Qt.callLater(view.focusPassword)
        onEnabledChanged: Qt.callLater(view.focusPassword)
        onAccepted: view.submit()
    }
    DbText {
        visible: !view.supported || (!view.editing && view.db.demo)
        text: !view.supported ? view.labels.dbEngineMissing : view.labels.dbDemo
        color: view.supported ? Skin.colors.muted : Skin.colors.warn
    }
    DbText {
        visible: view.checkAvailable && !view.db.demo
        text: view.labels.dbTestInfo
        font.pixelSize: Skin.text.caption
    }
    DbText {
        objectName: "db-test-result"
        visible: !view.editing && !!view.checked
        text: view.checked === "database" ? view.labels.dbTestOk : view.labels.dbTunnelOk
        color: Skin.colors.ok
    }
    DeskButton {
        objectName: "db-test-connection"
        Layout.fillWidth: true
        visible: view.checkAvailable
        enabled: commit.enabled
        symbol: "pulse"
        text: view.labels.dbTestConnection
        onClicked: view.check(false)
    }
    DeskButton {
        id: commit
        objectName: "db-submit"
        Layout.fillWidth: true
        primary: true
        enabled: view.supported && (view.editing ? view.valid : !view.routed || !!view.pane.tunnel)
        text: view.editing ? view.labels.dbSave : view.labels.dbConnect
        onClicked: view.submit()
    }
    DeskButton {
        objectName: "db-remove"
        Layout.fillWidth: true
        visible: view.editing && !!view.profileData.id
        ink: Skin.colors.warn
        flatStyle: true
        text: view.labels.dbDelete
        onClicked: view.pane.go("remove")
    }
}
