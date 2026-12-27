pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import GrigDesk.Terminal
import "../../components"
import "../../theme"

Rectangle {
    id: pane
    required property var host
    required property string page
    required property var memory
    readonly property var labels: host.nav.labels
    readonly property var desk: host.nav.desk
    readonly property string machine: desk.machines
        ? desk.machines.title(desk.machines.current, labels)
        : desk.port ? labels.thisComputer : labels.demo
    readonly property var dialog: review.visible ? review : ending.visible ? ending : null
    readonly property bool online: screen.phase === "online"
    readonly property bool connecting: screen.phase === "connecting"
    readonly property bool compact: width < Skin.limits.phone
    property bool commands: false
    property bool searching: false
    property bool missing: false

    clip: true
    color: Skin.colors.base

    // Открываем оболочку только по первому выбору панели или явному запросу.
    // Разрыв связи не должен запускать новый процесс и повторять ввод.
    function start() {
        if (visible && desk.connected && !online && !connecting) {
            commands = false
            searching = false
            screen.attach(desk.port, "machine:")
            screen.forceActiveFocus()
        }
    }

    function focusScreen() {
        if (visible && !commands && !searching && !dialog) {
            screen.forceActiveFocus()
        }
    }

    // Клавиатуру получает ровно один из трёх видов панели.
    // Закрытие поиска или списка команд возвращает ввод в текущую сессию.
    function selectView(mode) {
        commands = mode === "commands"
        searching = mode === "search"
        if (searching) {
            query.forceActiveFocus()
            query.selectAll()
        } else {
            focusScreen()
        }
    }

    function goBack() {
        if (!commands && !searching) {
            return false
        }
        selectView("screen")
        return true
    }

    Component.onCompleted: Qt.callLater(start)
    onVisibleChanged: {
        if (visible) {
            Qt.callLater(focusScreen)
        } else {
            review.close()
            ending.close()
            commands = false
            searching = false
        }
    }

    RowLayout {
        id: bar
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.leftMargin: Skin.space.lg
        anchors.rightMargin: pane.host.frameInset + Skin.space.md
        height: Skin.sizes.shortRow
        spacing: Skin.space.hairline

        PanelTitle {
            visible: !pane.searching && !pane.compact
            title: pane.commands ? pane.labels.terminalCommands : pane.labels.terminal
            compact: true
            Layout.rightMargin: Skin.space.lg
        }
        Dot {
            visible: !pane.searching
            color: pane.online ? Skin.colors.ok : pane.connecting ? Skin.colors.pending : Skin.colors.muted
            Layout.rightMargin: Skin.space.sm
        }
        Caption {
            visible: !pane.searching
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: pane.machine
            color: Skin.colors.muted
            font.pixelSize: Skin.text.caption
        }
        Search {
            id: query
            objectName: "machine-query"
            visible: pane.searching
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            placeholderText: pane.labels.sshFind
            clearLabel: pane.labels.clear
            invalid: pane.missing
            onTextChanged: pane.missing = false
            onAccepted: pane.missing = !screen.findNext(text)
        }
        DeskButton {
            visible: pane.searching
            symbol: "down"
            flatStyle: true
            enabled: !!query.text
            description: pane.labels.sshNext
            onClicked: query.accepted()
        }
        DeskButton {
            objectName: "machine-commands"
            visible: !pane.searching
            symbol: pane.commands ? "terminal" : "code"
            flatStyle: true
            description: pane.commands ? pane.labels.terminal : pane.labels.terminalCommands
            onClicked: pane.selectView(pane.commands ? "screen" : "commands")
        }
        DeskButton {
            visible: !pane.commands && !pane.searching && !!screen.selection
            symbol: "copy"
            flatStyle: true
            description: pane.labels.copy
            onClicked: screen.copy()
        }
        DeskButton {
            objectName: "machine-paste"
            visible: !pane.commands && !pane.searching && pane.online
            symbol: "paste"
            flatStyle: true
            description: pane.labels.sshInsert
            onClicked: screen.requestPaste()
        }
        DeskButton {
            visible: !pane.commands
            symbol: pane.searching ? "close" : "search"
            flatStyle: true
            description: pane.searching ? pane.labels.close : pane.labels.sshFind
            onClicked: pane.selectView(pane.searching ? "screen" : "search")
        }
        DeskButton {
            objectName: "machine-stop"
            visible: !pane.commands && !pane.searching && (pane.online || pane.connecting)
            symbol: "stop"
            flatStyle: true
            ink: hovered ? Skin.colors.warn : Skin.colors.muted
            description: pane.labels.sshEnd
            onClicked: ending.show(pane.labels.terminalEndTitle,
                pane.machine + "\n" + pane.labels.terminalEndHint, pane.labels.sshEnd,
                () => screen.detach(false))
        }
        Separator {
            vertical: true
            Layout.leftMargin: Skin.space.xs
            Layout.rightMargin: Skin.space.xs
        }
        PanelActions {
            host: pane.host
        }
    }
    Separator {
        id: line
        anchors.top: bar.bottom
        width: parent.width
    }
    TerminalView {
        id: screen
        objectName: "machine-screen"
        visible: !pane.commands
        enabled: visible && !pane.dialog
        anchors.top: line.bottom
        anchors.bottom: status.top
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.margins: Skin.space.md
        anchors.leftMargin: Skin.space.lg
        foreground: Skin.colors.ink
        background: Skin.colors.base
        accent: Skin.colors.accent
        ansiColors: Skin.colors.ansi
        fontSize: Skin.text.body
        Accessible.name: pane.labels.terminal + " · " + pane.machine
        onPasteRequested: text => {
            review.proposal = text
            review.open()
        }
        onSearchRequested: pane.selectView("search")
        onPhaseChanged: {
            if (phase === "offline") {
                review.close()
                ending.close()
            }
        }
    }
    DeskButton {
        visible: screen.visible && screen.scrolled
        anchors.bottom: screen.bottom
        anchors.right: screen.right
        symbol: "down"
        description: pane.labels.sshBottom
        onClicked: screen.scrollToEnd()
    }
    RowLayout {
        id: status
        visible: !pane.online && !pane.commands
        anchors.bottom: parent.bottom
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.leftMargin: Skin.space.lg
        anchors.rightMargin: Skin.space.md
        height: visible ? Skin.sizes.shortRow : 0
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            color: Skin.colors.muted
            text: pane.connecting ? pane.labels.sshAttaching : pane.labels.terminalClosed
        }
        DeskButton {
            objectName: "machine-connect"
            visible: !pane.connecting
            enabled: pane.desk.connected
            symbol: "play"
            text: pane.compact ? "" : pane.labels.terminalStart
            description: pane.labels.terminalStart
            onClicked: pane.start()
        }
    }
    Loader {
        anchors.top: line.bottom
        anchors.bottom: parent.bottom
        width: parent.width
        active: pane.commands
        sourceComponent: WorkspacePanel {
            host: pane.host
            memory: pane.memory
            page: pane.page
            showHeader: false
        }
    }
    TerminalPaste {
        id: review
        labels: pane.labels
        terminal: screen
        destination: pane.machine
        acceptName: "machine-insert"
    }
    ConfirmAction {
        id: ending
        prefix: "machine-end"
        labels: pane.labels
        onClosed: pane.focusScreen()
    }
}
