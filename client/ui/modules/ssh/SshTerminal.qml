pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import GrigDesk.Terminal
import "../../components"
import "../../services"
import "../../theme"

Rectangle {
    id: consoleArea
    required property var pane
    readonly property var labels: pane.labels
    readonly property var ssh: pane.ssh
    readonly property var session: ssh.selected
    readonly property string sessionId: session?.id || ""
    readonly property bool online: emulator.phase === "online" && !ssh.lost
    readonly property bool offline: emulator.phase === "offline" && !ssh.lost
    readonly property bool preview: !!ssh.proposal && !!sessionId && ssh.recipient === sessionId
    readonly property bool blocked: preview || ending
    property bool ending: false
    property bool searching: false
    property bool noMatch: false
    property bool mounted: false

    color: Skin.colors.base
    clip: true

    /**
     * Сетевой канал привязан к идентификатору, не к объекту строки.
     * Периодическое обновление, новый чат и изменение размера его не пересоздают.
     */
    function attach() {
        if (mounted && sessionId && !ssh.lost) {
            emulator.attach(pane.nav.desk.port, sessionId)
        }
    }

    // Поле поиска забирает клавиатуру только по действию человека.
    // Закрытие поиска возвращает её терминалу той же сессии.
    function toggleSearch() {
        searching = !searching
        if (searching) {
            search.forceActiveFocus()
            search.selectAll()
        } else {
            emulator.forceActiveFocus()
        }
    }

    function dismiss() {
        ending = false
        ssh.dismiss()
        emulator.forceActiveFocus()
    }

    onSessionIdChanged: {
        if (mounted) {
            ending = false
            searching = false
            search.clear()
            emulator.detach(true)
            Qt.callLater(attach)
        }
    }
    Component.onCompleted: {
        mounted = true
        Qt.callLater(attach)
    }

    Connections {
        target: consoleArea.pane.host
        function onLeaving() {
            consoleArea.mounted = false
            emulator.detach(true)
        }
    }
    Connections {
        target: consoleArea.ssh
        function onLostChanged() {
            if (consoleArea.ssh.lost) {
                emulator.detach(false)
                consoleArea.ending = false
                consoleArea.ssh.dismiss()
            }
        }
        function onReviewing() {
            consoleArea.ending = false
        }
        // На время входа фокус остаётся на панели. Если человек уже перешёл
        // к сообщению, сетевой ответ не должен направить текст в оболочку.
        function onOpened(userChoice) {
            if (!consoleArea.blocked && (userChoice || consoleArea.pane.activeFocus)) {
                emulator.forceActiveFocus()
            }
        }
    }

    ColumnLayout {
        anchors.centerIn: parent
        width: Math.min(parent.width - Skin.space.gutter, Skin.sizes.sshDirectory)
        visible: !consoleArea.session
        spacing: Skin.space.lg
        Glyph {
            Layout.alignment: Qt.AlignHCenter
            name: "terminal"
            size: Skin.sizes.avatar
            ink: Skin.colors.accent
        }
        Caption {
            Layout.fillWidth: true
            text: consoleArea.labels.sshSelect
            color: Skin.colors.soft
            horizontalAlignment: Text.AlignHCenter
            wrapMode: Text.Wrap
            elide: Text.ElideNone
        }
    }

    ColumnLayout {
        visible: !!consoleArea.session
        anchors.fill: parent
        spacing: 0

        RowLayout {
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.sidebar
            Layout.rightMargin: Skin.space.md
            Layout.preferredHeight: Skin.sizes.row + Skin.space.sm
            spacing: Skin.space.md
            Dot {
                color: consoleArea.online ? Skin.colors.ok : consoleArea.offline || consoleArea.ssh.lost
                    ? Skin.colors.warn : Skin.colors.pending
            }
            ColumnLayout {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                spacing: Skin.space.xs
                RowLayout {
                    Layout.fillWidth: true
                    spacing: Skin.space.md
                    Caption {
                        objectName: "ssh-title"
                        Layout.minimumWidth: 0
                        Layout.preferredWidth: Math.ceil(implicitWidth) + Skin.space.hairline
                        text: consoleArea.session ? consoleArea.pane.title(consoleArea.session) : ""
                        font.weight: Skin.text.strong
                        font.pixelSize: Skin.text.label
                    }
                    RoleBadge {
                        Layout.maximumWidth: consoleArea.width * 0.3
                        role: consoleArea.session?.role || ""
                    }
                    Item {
                        Layout.fillWidth: true
                    }
                }
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: consoleArea.session ? consoleArea.pane.address(consoleArea.session)
                        + "  ·  " + Format.time(consoleArea.session.openedAt) : ""
                    color: Skin.colors.muted
                    font.pixelSize: Skin.text.caption
                }
            }
            DeskButton {
                objectName: "ssh-reload"
                symbol: "refresh"
                flatStyle: true
                description: consoleArea.labels.reload
                enabled: !consoleArea.ssh.loading && !consoleArea.ssh.busy
                onClicked: consoleArea.ssh.refresh()
            }
        }
        RowLayout {
            visible: consoleArea.searching
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.md
            Layout.rightMargin: Skin.space.md
            Layout.bottomMargin: Skin.space.md
            spacing: Skin.space.xs
            Search {
                id: search
                objectName: "ssh-find-input"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                clearLabel: consoleArea.labels.clear
                placeholderText: consoleArea.labels.sshFind
                invalid: consoleArea.noMatch
                onTextChanged: consoleArea.noMatch = false
                onAccepted: consoleArea.noMatch = !emulator.findNext(text)
            }
            DeskButton {
                objectName: "ssh-find-next"
                symbol: "down"
                enabled: !!search.text
                flatStyle: true
                description: consoleArea.labels.sshNext
                onClicked: search.accepted()
            }
            DeskButton {
                symbol: "close"
                flatStyle: true
                description: consoleArea.labels.close
                onClicked: consoleArea.toggleSearch()
            }
        }
        RowLayout {
            visible: !!consoleArea.ssh.live?.agentAllowed
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.lg
            Layout.rightMargin: Skin.space.md
            Layout.bottomMargin: Skin.space.md
            Caption {
                Layout.fillWidth: true
                text: consoleArea.labels.sshShared
                wrapMode: Text.Wrap
                elide: Text.ElideNone
                color: Skin.colors.pending
                font.pixelSize: Skin.text.caption
            }
            DeskButton {
                objectName: "ssh-revoke"
                text: consoleArea.labels.sshRevoke
                enabled: !consoleArea.ssh.busy
                onClicked: consoleArea.ssh.perform("revoke", {id: consoleArea.sessionId})
            }
        }
        StateMessage {
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.md
            Layout.rightMargin: Skin.space.md
            Layout.bottomMargin: Skin.space.md
            visible: !consoleArea.pane.split && !!failure && !consoleArea.ending
            labels: consoleArea.labels
            failure: consoleArea.ssh.failure || consoleArea.ssh.issue
        }
        Separator {
            Layout.fillWidth: true
        }
        Item {
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 0
            clip: true
            TerminalView {
                id: emulator
                objectName: "ssh-screen"
                anchors.fill: parent
                anchors.margins: Skin.space.lg
                enabled: !consoleArea.blocked
                foreground: Skin.colors.ink
                ansiColors: Skin.colors.ansi
                background: Skin.colors.base
                accent: Skin.colors.accent
                fontSize: Skin.text.body
                Accessible.name: consoleArea.labels.terminal
                onPasteRequested: text => consoleArea.ssh.stage(text)
                onSearchRequested: consoleArea.toggleSearch()
                onSessionsChanged: consoleArea.ssh.invalidate()
                onPhaseChanged: {
                    if (phase === "offline") {
                        consoleArea.ssh.invalidate()
                    }
                }
            }
            DeskButton {
                visible: emulator.scrolled
                anchors.right: parent.right
                anchors.bottom: parent.bottom
                anchors.margins: Skin.space.lg
                symbol: "down"
                description: consoleArea.labels.sshBottom
                onClicked: emulator.scrollToEnd()
            }
            Caption {
                anchors.centerIn: parent
                visible: emulator.phase === "connecting"
                text: consoleArea.labels.sshAttaching
                color: Skin.colors.muted
            }
        }
        Separator {
            Layout.fillWidth: true
        }
        // Панель действий занимает место строки состояния. Появление выделения
        // не перекрывает вывод и не меняет размер удалённого терминала.
        Item {
            Layout.fillWidth: true
            Layout.preferredHeight: Skin.sizes.button + Skin.sizes.noticeLine + Skin.space.md
            SshSelection {
                id: actions
                anchors.fill: parent
                visible: !!emulator.selection.trim() || (undo && consoleArea.online)
                pane: consoleArea.pane
                screen: emulator
            }
            RowLayout {
                visible: !actions.visible
                anchors.fill: parent
                anchors.leftMargin: Skin.space.lg
                anchors.rightMargin: Skin.space.sm
                spacing: Skin.space.sm
                Glyph {
                    name: consoleArea.ssh.lost || consoleArea.offline ? "info" : "shield"
                    size: Skin.sizes.iconSmall
                    ink: consoleArea.ssh.lost || consoleArea.offline ? Skin.colors.warn : Skin.colors.muted
                }
                Caption {
                    objectName: "ssh-status"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: consoleArea.ssh.lost ? consoleArea.labels.sshEnded
                        : consoleArea.offline ? consoleArea.labels.sshOffline
                        : consoleArea.ssh.failure ? consoleArea.labels.sshAccessUnknown
                        : consoleArea.ssh.live?.agentAllowed ? consoleArea.labels.sshAgentOn
                        : consoleArea.labels.sshAgentOff
                    font.pixelSize: Skin.text.caption
                    color: consoleArea.ssh.lost || consoleArea.offline ? Skin.colors.warn : Skin.colors.muted
                    wrapMode: Text.Wrap
                    elide: Text.ElideNone
                }
                DeskButton {
                    objectName: "ssh-session-action"
                    text: consoleArea.ssh.lost ? consoleArea.labels.sshBack
                        : consoleArea.offline ? consoleArea.labels.sshResume : consoleArea.labels.sshEnd
                    enabled: !consoleArea.ssh.busy
                    flatStyle: true
                    font.pixelSize: Skin.text.caption
                    ink: hovered ? Skin.colors.accent : Skin.colors.soft
                    onClicked: {
                        if (consoleArea.ssh.lost) {
                            consoleArea.pane.servers()
                        } else if (consoleArea.offline) {
                            emulator.forceActiveFocus()
                            consoleArea.attach()
                        } else {
                            consoleArea.ending = true
                        }
                    }
                }
            }
        }
    }

    SshDecision {
        anchors.fill: parent
        visible: consoleArea.blocked
        area: consoleArea
        screen: emulator
    }
}
