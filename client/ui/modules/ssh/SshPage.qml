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
        const prefix = peers.length > 1 && number ? "#" + number + " · " : ""
        return prefix + project(session.projectId) + " / " + session.label
    }

    function edit(item) {
        ssh.cancelLogin()
        editing = item
    }

    /**
     * В узкой панели возвращаемся к выбранной вкладке без фильтра.
     * Закрываем только представление терминала, сама сессия остаётся на сервере.
     */
    function servers() {
        ssh.browse()
        directory.showAll()
    }

    /**
     * Системная кнопка возврата сначала закрывает вложенный экран.
     * Терминал в широкой панели остаётся рядом с каталогом.
     */
    function goBack() {
        if (terminal.blocked) {
            terminal.dismiss()
        } else if (terminal.searching) {
            terminal.toggleSearch()
        } else if (terminalOnly) {
            servers()
        } else if (editing) {
            if (!ssh.busy) {
                edit(null)
            }
        } else if (ssh.target) {
            if (!ssh.busy || ssh.probing) {
                ssh.cancelLogin()
            }
        } else {
            return directory.back()
        }
        return true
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
            if (directory.sessionsTab) {
                directory.switchTab(false)
                directory.showAll()
            }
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
            Layout.leftMargin: pageRoot.terminalOnly ? Skin.space.md : Skin.space.pageInset
            Layout.rightMargin: pageRoot.host.frameInset + Skin.space.md
            Layout.preferredHeight: Skin.sizes.headingRow
            spacing: Skin.space.hairline
            DeskButton {
                objectName: "ssh-back"
                visible: pageRoot.terminalOnly
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                alignLeft: true
                symbol: "back"
                text: directory.sessionsTab ? pageRoot.labels.sshSessions : pageRoot.labels.sshServers
                labelWeight: Skin.text.strong
                ink: Skin.colors.ink
                flatStyle: true
                onClicked: pageRoot.servers()
            }
            PanelTitle {
                visible: !pageRoot.terminalOnly
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                title: pageRoot.labels.ssh
                compact: true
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
                    id: directory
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
