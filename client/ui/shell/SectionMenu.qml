pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../components"
import "../theme"

Popup {
    id: popup
    required property Navigation nav
    readonly property var labels: nav.labels
    property string group: ""
    property Item trigger: null
    property real top: 0
    required property real railWidth
    readonly property var entries: group === "sections"
        ? nav.left.filter(item => item.id !== "tools")
        : group === "dock" ? nav.right.concat(nav.tools) : nav.tools
    readonly property var matches: entries.filter(item =>
        item.title.toLowerCase().includes(search.text.trim().toLowerCase()))
    parent: Overlay.overlay
    modal: true
    focus: true
    padding: Skin.space.panel
    scale: Skin.zoom
    transformOrigin: Popup.TopLeft
    width: nav.phone ? parent.width / scale : Math.min(352, parent.width / scale - railWidth)
    height: nav.phone ? parent.height / scale
        : Math.min(136 + entries.length * Skin.sizes.menuItem, parent.height / scale - 24)
    x: nav.phone ? 0 : railWidth * scale
    y: nav.phone ? 0 : Math.max(12, Math.min(top, parent.height - height * scale - 12))
    background: PopupSurface {
        radius: popup.nav.phone ? 0 : Skin.radius.menu
    }
    Overlay.modal: Rectangle { color: popup.nav.phone ? Skin.colors.base : Skin.colors.menuShade }

    /**
     * Каталог слева примыкает к кнопке. На телефоне на том же месте в дереве
     * открывается полноэкранный список с подписями и поиском без автоклавиатуры.
     */
    function show(kind, source) {
        group = kind
        trigger = source
        top = source.mapToItem(parent, 0, 0).y
        search.clear()
        open()
        list.positionViewAtBeginning()
        list.forceActiveFocus()
    }

    onClosed: {
        if (trigger && trigger.visible) {
            trigger.forceActiveFocus()
        }
        trigger = null
    }
    contentItem: ColumnLayout {
        spacing: Skin.space.row
        RowLayout {
            Caption {
                Layout.fillWidth: true
                text: popup.group === "sections" ? popup.labels.sections : popup.labels.tools
                font.pixelSize: Skin.text.panelTitle
                font.weight: Skin.text.strong
            }
            DeskButton {
                objectName: "refreshSections"
                symbol: "refresh"
                flatStyle: true
                description: popup.labels.reload
                enabled: !popup.nav.loading
                onClicked: popup.nav.refresh(false)
            }
            DeskButton {
                objectName: "closeSections"
                symbol: "close"
                flatStyle: true
                description: popup.labels.close
                onClicked: popup.close()
            }
        }
        Search {
            id: search
            objectName: "menuSearch"
            Layout.fillWidth: true
            placeholderText: popup.labels.menuFind
            clearLabel: popup.labels.clear
            onAccepted: {
                if (list.count === 1) {
                    list.select(0)
                }
            }
        }
        ListView {
            id: list
            objectName: "sectionList"
            Layout.fillWidth: true
            Layout.fillHeight: true
            clip: true
            model: popup.matches
            ScrollBar.vertical: ScrollBar {}
            Keys.onReturnPressed: select(currentIndex)
            Keys.onEnterPressed: select(currentIndex)
            function select(index) {
                const item = popup.matches[index]
                if (item) {
                    popup.close()
                    popup.nav.choose(item)
                }
            }
            StateMessage {
                visible: !list.count
                anchors.centerIn: parent
                labels: popup.labels
                filtered: true
            }
            delegate: AbstractButton {
                id: button
                required property int index
                required property var modelData
                readonly property bool active: [popup.nav.tool, popup.nav.section].includes(modelData.id)
                objectName: "entry-" + modelData.id
                width: list.width
                height: Skin.sizes.menuItem
                Accessible.name: modelData.title
                onClicked: list.select(index)
                background: ActionSurface {
                    control: button
                    selected: button.active
                    radius: Skin.radius.choice
                    focused: button.visualFocus || (button.ListView.isCurrentItem && list.activeFocus)
                }
                contentItem: RowLayout {
                    spacing: Skin.space.itemInset
                    Item { implicitWidth: 1 }
                    Glyph {
                        name: button.modelData.symbol
                        ink: button.active ? Skin.colors.accent : Skin.colors.soft
                    }
                    Caption {
                        Layout.fillWidth: true
                        text: button.modelData.title
                        color: button.active ? Skin.colors.accent : Skin.colors.ink
                        font.pixelSize: Skin.text.label
                    }
                    Caption {
                        text: String(button.modelData.count || "")
                        color: Skin.colors.accent
                    }
                    Item { implicitWidth: 4 }
                }
            }
        }
    }
}
