pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: pageRoot
    required property var host
    required property var memory
    required property string page
    readonly property var nav: host.nav
    readonly property var labels: nav.labels
    readonly property var ssh: nav.desk.ssh
    readonly property var catalog: host.context.catalog
    readonly property bool split: width >= Skin.limits.sshSplit
    readonly property bool terminalOnly: !split && !!ssh.selected
    property var editing: null

    color: Skin.colors.side
    clip: true

    function project(id) {
        return catalog.project(id)?.title || id
    }

    function address(item) {
        const host = item.host.includes(":") ? "[" + item.host + "]" : item.host
        return item.user + "@" + host + (item.port === 22 ? "" : ":" + item.port)
    }

    /**
     * Два входа на один сервер различаем по порядку открытия даже при
     * одинаковых адресе, имени и времени начала с точностью до минуты.
     */
    function title(session) {
        const peers = ssh.sessions.filter(s => s.connectionId === session.connectionId)
        const number = peers.findIndex(s => s.id === session.id) + 1
        const suffix = peers.length > 1 && number ? " · #" + number : ""
        return project(session.projectId) + " / " + session.label + suffix
    }

    function edit(item) {
        ssh.cancelLogin()
        editing = item
    }

    Component.onCompleted: ssh.refresh()

    Connections {
        target: pageRoot.host
        function onLeaving() {
            pageRoot.ssh.cancelLogin()
            pageRoot.ssh.dismiss()
        }
    }
    Connections {
        target: pageRoot.ssh
        function onSaved() {
            pageRoot.editing = null
        }
        function onOpened() {
            pageRoot.editing = null
        }
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        RowLayout {
            Layout.fillWidth: true
            Layout.leftMargin: pageRoot.terminalOnly ? Skin.space.sm : Skin.space.sidebar
            Layout.rightMargin: pageRoot.host.frameInset + Skin.space.md
            Layout.preferredHeight: Skin.sizes.heading - Skin.sizes.border
            spacing: Skin.space.hairline
            DeskButton {
                objectName: "ssh-back"
                visible: pageRoot.terminalOnly
                symbol: "back"
                description: pageRoot.labels.sshBack
                flatStyle: true
                onClicked: pageRoot.ssh.browse()
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: pageRoot.labels.ssh
                font.pixelSize: Skin.text.panelTitle
                font.weight: Skin.text.strong
            }
            DeskButton {
                objectName: "ssh-add"
                visible: !pageRoot.terminalOnly
                enabled: !pageRoot.editing && !pageRoot.ssh.busy
                flatStyle: true
                symbol: "plus"
                ink: Skin.colors.accent
                description: pageRoot.labels.sshAdd
                onClicked: pageRoot.edit({})
            }
            DeskButton {
                objectName: "ssh-find"
                visible: !!pageRoot.ssh.selected
                enabled: !terminal.blocked
                flatStyle: true
                symbol: "search"
                description: pageRoot.labels.sshFind
                onClicked: terminal.toggleSearch()
            }
            PanelActions {
                host: pageRoot.host
            }
        }
        Separator {
            Layout.fillWidth: true
        }
        RowLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            spacing: 0
            Item {
                visible: !pageRoot.terminalOnly
                Layout.fillHeight: true
                Layout.fillWidth: !pageRoot.split
                Layout.preferredWidth: Skin.sizes.sshDirectory
                SshDirectory {
                    visible: !pageRoot.editing
                    anchors.fill: parent
                    pane: pageRoot
                }
                Loader {
                    anchors.fill: parent
                    active: !!pageRoot.editing
                    sourceComponent: SshProfile {
                        pane: pageRoot
                    }
                }
            }
            Separator {
                visible: pageRoot.split
                Layout.fillHeight: true
                vertical: true
                implicitWidth: Skin.sizes.border
            }
            SshTerminal {
                id: terminal
                visible: pageRoot.split || pageRoot.terminalOnly
                Layout.fillWidth: true
                Layout.fillHeight: true
                Layout.minimumWidth: 0
                pane: pageRoot
            }
        }
    }
}
