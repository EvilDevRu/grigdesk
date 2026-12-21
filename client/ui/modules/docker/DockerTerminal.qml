pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import QtQuick.Controls.Basic
import GrigDesk.Terminal
import "../../components"
import "../../theme"

ColumnLayout {
    id: consoleArea
    required property var detail
    readonly property var pane: detail.pane
    readonly property var labels: detail.labels
    readonly property var dialog: review.visible ? review : null
    readonly property bool allowed: !!pane.settings.allowExec && detail.running
    readonly property bool online: screen.phase === "online"
    readonly property bool offline: screen.phase === "offline"
    readonly property string containerId: detail.entry.id
    property bool searching: false
    property bool missing: false
    spacing: 0

    // Только явный выбор вкладки или кнопки создаёт новую оболочку.
    // После обрыва, остановки или возврата из фокуса ввод не восстанавливаем.
    function attach() {
        if (allowed && pane.active && pane.tab === "terminal" && containerId) {
            screen.attach(pane.desk.port, "docker:" + containerId)
            screen.forceActiveFocus()
        }
    }

    function detach() {
        review.close()
        screen.detach(true)
    }

    function toggleSearch() {
        searching = !searching
        if (searching) {
            query.forceActiveFocus()
            query.selectAll()
        } else {
            screen.forceActiveFocus()
        }
    }

    Component.onCompleted: Qt.callLater(attach)
    onAllowedChanged: {
        if (!allowed) {
            detach()
        }
    }
    Connections {
        target: consoleArea.pane
        function onActiveChanged() {
            if (!consoleArea.pane.active) {
                consoleArea.detach()
            }
        }
        function onSelectedIdChanged() {
            consoleArea.detach()
        }
    }

    RowLayout {
        visible: consoleArea.allowed && consoleArea.online
        Layout.fillWidth: true
        Layout.leftMargin: Skin.space.lg
        Layout.rightMargin: Skin.space.lg
        Layout.preferredHeight: Skin.sizes.shortRow
        spacing: Skin.space.xs
        Search {
            id: query
            visible: consoleArea.searching
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            placeholderText: consoleArea.labels.sshFind
            clearLabel: consoleArea.labels.clear
            invalid: consoleArea.missing
            onTextChanged: consoleArea.missing = false
            onAccepted: consoleArea.missing = !screen.findNext(text)
        }
        DeskButton {
            visible: consoleArea.searching
            description: consoleArea.labels.sshNext
            symbol: "down"
            flatStyle: true
            onClicked: consoleArea.missing = !screen.findNext(query.text)
        }
        Item {
            visible: !consoleArea.searching
            Layout.fillWidth: true
        }
        DeskButton {
            visible: !consoleArea.searching
            description: consoleArea.labels.copy
            symbol: "copy"
            enabled: !!screen.selection
            flatStyle: true
            onClicked: screen.copy()
        }
        DeskButton {
            description: consoleArea.searching ? consoleArea.labels.close : consoleArea.labels.sshFind
            symbol: consoleArea.searching ? "close" : "search"
            flatStyle: true
            onClicked: consoleArea.toggleSearch()
        }
        DeskButton {
            description: consoleArea.labels.stop
            symbol: "stop"
            ink: Skin.colors.warn
            flatStyle: true
            onClicked: consoleArea.detach()
        }
    }
    Caption {
        visible: !consoleArea.allowed || !consoleArea.online
        Layout.fillWidth: true
        Layout.margins: Skin.space.lg
        wrapMode: Text.Wrap
        color: Skin.colors.muted
        horizontalAlignment: Text.AlignHCenter
        text: !consoleArea.pane.settings.allowExec ? consoleArea.labels.dockerForbidden
            : !consoleArea.detail.running ? consoleArea.labels.dockerExecStopped
            : screen.phase === "connecting" ? consoleArea.labels.sshAttaching
            : consoleArea.labels.dockerExecEnd
    }
    DeskButton {
        visible: consoleArea.allowed && (consoleArea.offline || screen.phase === "idle")
        Layout.alignment: Qt.AlignHCenter
        symbol: "terminal"
        text: consoleArea.labels.dockerExecOpen
        onClicked: consoleArea.attach()
    }
    Item {
        Layout.fillWidth: true
        Layout.fillHeight: true
        clip: true
        TerminalView {
            id: screen
            objectName: "docker-terminal"
            anchors.fill: parent
            anchors.margins: Skin.space.lg
            enabled: !review.visible
            foreground: Skin.colors.ink
            background: Skin.colors.base
            accent: Skin.colors.accent
            ansiColors: Skin.colors.ansi
            fontSize: Skin.text.body
            Accessible.name: consoleArea.labels.terminal
            onPasteRequested: text => {
                review.proposal = text
                review.open()
            }
            onSearchRequested: consoleArea.toggleSearch()
        }
        DeskButton {
            visible: screen.scrolled
            anchors.right: parent.right
            anchors.bottom: parent.bottom
            anchors.margins: Skin.space.lg
            symbol: "down"
            description: consoleArea.labels.sshBottom
            onClicked: screen.scrollToEnd()
        }
    }

    Sheet {
        id: review
        parent: consoleArea.Overlay.overlay || consoleArea
        property string proposal: ""
        readonly property bool acceptable: screen.canInsert(proposal)
        targetHeight: Skin.sizes.agentWidth
        onClosed: {
            proposal = ""
            screen.forceActiveFocus()
        }
        contentItem: ColumnLayout {
            spacing: Skin.space.lg
            Caption {
                Layout.fillWidth: true
                font.pixelSize: Skin.text.panelTitle
                font.weight: Skin.text.strong
                text: consoleArea.labels.sshReview
            }
            Caption {
                Layout.fillWidth: true
                text: consoleArea.detail.entry.name + " · " + consoleArea.detail.entry.image
                color: Skin.colors.accent
            }
            Flickable {
                id: preview
                Layout.fillWidth: true
                Layout.fillHeight: true
                contentHeight: payload.implicitHeight
                clip: true
                ScrollBar.vertical: ScrollBar {}
                Caption {
                    id: payload
                    width: preview.width
                    wrapMode: Text.Wrap
                    elide: Text.ElideNone
                    font.family: Skin.text.mono
                    text: review.acceptable ? review.proposal : consoleArea.labels.sshSingleLine
                }
            }
            Caption {
                Layout.fillWidth: true
                text: consoleArea.labels.sshInsertHint
                wrapMode: Text.Wrap
                color: Skin.colors.muted
            }
            RowLayout {
                Layout.alignment: Qt.AlignRight
                DeskButton {
                    text: consoleArea.labels.cancel
                    onClicked: review.close()
                }
                DeskButton {
                    objectName: "docker-insert"
                    text: consoleArea.labels.sshInsert
                    primary: true
                    enabled: consoleArea.online && review.acceptable
                    onClicked: {
                        if (screen.insert(review.proposal)) {
                            review.close()
                        }
                    }
                }
            }
        }
    }
}
