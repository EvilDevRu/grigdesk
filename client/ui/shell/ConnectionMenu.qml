pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../components"
import "../state"
import "../theme"

Popup {
    id: popup
    required property Computers machines
    required property var labels
    required property Item trigger
    readonly property string address: machines.computer(machines.current)?.address || ""
    readonly property bool canClose: !machines.busy || machines.waiting
    property bool details: false

    parent: Overlay.overlay
    modal: true
    focus: true
    padding: Skin.space.lg
    scale: Skin.zoom
    transformOrigin: Popup.TopLeft
    width: Math.min(Skin.sizes.connectionMenu, parent.width / scale - 2 * Skin.space.sm)
    height: Math.min(menu.implicitHeight + 2 * padding, (parent.height - y) / scale - Skin.space.sm)
    closePolicy: canClose ? Popup.CloseOnEscape | Popup.CloseOnPressOutside : Popup.NoAutoClose
    background: PopupSurface {}
    Overlay.modal: Rectangle {
        color: Skin.colors.menuShade
    }

    /**
     * Привязываем меню к правому краю кнопки даже при масштабировании окна.
     * На узком экране доступна вся ширина с небольшим отступом от рамки.
     */
    function position() {
        const at = trigger.mapToItem(parent, trigger.width, trigger.height)
        x = Math.max(Skin.space.sm, Math.min(at.x, parent.width - Skin.space.sm) - width * scale)
        y = at.y + Skin.space.sm
    }

    onAboutToShow: position()
    onClosed: {
        details = false
        machines.cancel()
        trigger.forceActiveFocus()
    }

    Connections {
        target: popup.parent
        function onWidthChanged() {
            if (popup.visible) {
                popup.position()
            }
        }
    }
    Connections {
        target: popup.machines
        function onActivated() {
            popup.close()
        }
    }

    contentItem: Flickable {
        id: scroller
        clip: true
        contentWidth: width
        contentHeight: menu.implicitHeight
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: ScrollBar {}
        ColumnLayout {
            id: menu
            width: scroller.width
            spacing: Skin.space.sm

            RowLayout {
                Layout.fillWidth: true
                Layout.leftMargin: Skin.space.md
                Layout.bottomMargin: Skin.space.xs
                visible: !popup.machines.pairing
                spacing: Skin.space.md
                Caption {
                    Layout.fillWidth: true
                    text: popup.labels.connection
                    font.pixelSize: Skin.text.compactTitle
                    font.weight: Skin.text.strong
                }
                Dot {
                    color: status.color
                }
                Caption {
                    id: status
                    objectName: "networkState"
                    color: popup.machines.switching ? Skin.colors.pending
                        : popup.machines.online ? Skin.colors.ok : Skin.colors.warn
                    text: popup.machines.switching ? popup.labels.connectingNow
                        : popup.machines.online ? popup.labels.onlineState : popup.labels.offlineState
                }
                DeskButton {
                    symbol: "close"
                    flatStyle: true
                    enabled: popup.canClose
                    description: popup.labels.close
                    onClicked: popup.close()
                }
            }

            PairComputer {
                visible: popup.machines.pairing
                Layout.fillWidth: true
                Layout.margins: Skin.space.md
                machines: popup.machines
                labels: popup.labels
                compact: true
            }

            ColumnLayout {
                Layout.fillWidth: true
                visible: !popup.machines.pairing
                spacing: Skin.space.xs

                Repeater {
                    model: popup.machines.computers
                    DeskButton {
                        id: entry
                        required property var modelData
                        objectName: "computer-" + modelData.id
                        Layout.fillWidth: true
                        Layout.preferredHeight: Skin.sizes.row
                        selected: modelData.id === popup.machines.current
                        enabled: selected || popup.machines.canChange
                        flatStyle: true
                        text: popup.machines.title(modelData.id, popup.labels)
                        onClicked: {
                            if (!selected) {
                                popup.machines.choose(modelData.id)
                            } else if (popup.canClose) {
                                popup.close()
                            }
                        }
                        contentItem: RowLayout {
                            spacing: Skin.space.lg
                            Glyph {
                                name: entry.modelData.id === 1 ? "server" : "rack"
                                ink: entry.selected ? status.color : Skin.colors.muted
                            }
                            ColumnLayout {
                                Layout.fillWidth: true
                                spacing: Skin.space.micro
                                Caption {
                                    Layout.fillWidth: true
                                    text: entry.text
                                    font.weight: Skin.text.strong
                                    font.pixelSize: Skin.text.label
                                }
                                Caption {
                                    Layout.fillWidth: true
                                    text: entry.modelData.id === 1 ? popup.labels.localServer
                                        : popup.labels.remoteServer
                                    color: Skin.colors.muted
                                    font.pixelSize: Skin.text.caption
                                }
                            }
                            Glyph {
                                visible: entry.selected
                                name: "check"
                                ink: status.color
                            }
                        }
                    }
                }
                DeskButton {
                    objectName: "addComputer"
                    Layout.fillWidth: true
                    Layout.preferredHeight: Skin.sizes.menuItem
                    symbol: "plus"
                    flatStyle: true
                    alignLeft: true
                    text: popup.labels.connectAnother
                    ink: Skin.colors.accent
                    enabled: popup.machines.canChange
                    onClicked: popup.machines.add()
                }
                Caption {
                    Layout.fillWidth: true
                    Layout.margins: Skin.space.sm
                    visible: !!text
                    text: popup.machines.blocked || popup.machines.dictating ? popup.labels.switchBusy : ""
                    color: Skin.colors.muted
                    wrapMode: Text.Wrap
                }
                Separator {
                    Layout.fillWidth: true
                    Layout.margins: Skin.space.sm
                }
                Caption {
                    readonly property string issue: popup.machines.problem || popup.machines.outage
                    Layout.fillWidth: true
                    Layout.margins: Skin.space.sm
                    visible: !!issue
                    text: issue ? popup.machines.explanation(issue, popup.machines.problem
                        ? popup.machines.target : popup.machines.current, popup.labels) : ""
                    color: Skin.colors.warn
                    wrapMode: Text.Wrap
                }
                DeskButton {
                    objectName: "reconnect"
                    Layout.fillWidth: true
                    symbol: "refresh"
                    flatStyle: true
                    alignLeft: true
                    enabled: !popup.machines.busy && !popup.machines.dictating
                    text: popup.labels.reconnect
                    onClicked: popup.machines.choose(popup.machines.current)
                }
                DeskButton {
                    objectName: "connectionInfo"
                    Layout.fillWidth: true
                    flatStyle: true
                    symbol: "info"
                    alignLeft: true
                    dropdown: true
                    text: popup.labels.connectionInfo
                    onClicked: popup.details = !popup.details
                }
                Caption {
                    objectName: "connectionAddress"
                    Layout.fillWidth: true
                    Layout.leftMargin: Skin.space.md
                    visible: popup.details
                    text: popup.address
                    wrapMode: Text.WrapAnywhere
                    color: Skin.colors.soft
                }
            }
        }
    }
}
