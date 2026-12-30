pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../components"
import "../services"
import "../theme"

Popup {
    id: popup

    required property Navigation nav
    required property real railWidth

    readonly property var labels: nav.labels
    property string group: ""
    property Item trigger: null
    property real anchorY: 0

    readonly property var entries: group === "sections"
        ? nav.left.filter(item => item.id !== "tools")
        : group === "dock" ? nav.right.concat(nav.tools) : nav.tools
    readonly property string query: nav.phone ? search.text.trim().toLowerCase() : ""
    readonly property var matches: query ? entries.filter(item => item.title.toLowerCase().includes(query))
        : entries
    readonly property int rowHeight: nav.phone ? Skin.sizes.menuItem : Skin.sizes.toolsMenuRow
    readonly property real edge: Skin.space.sm * scale

    parent: Overlay.overlay
    modal: true
    focus: true
    closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutside
    padding: nav.phone ? Skin.space.panel : Skin.space.sm
    scale: Skin.zoom
    transformOrigin: Popup.TopLeft
    width: nav.phone ? parent.width / scale
        : Math.min(Skin.sizes.toolsMenuWidth, parent.width / scale - railWidth)
    height: nav.phone ? parent.height / scale
        : Math.min(2 * padding + entries.length * rowHeight, (parent.height - 2 * edge) / scale)
    x: nav.phone ? 0 : railWidth * scale
    y: nav.phone ? 0 : Math.max(edge, Math.min(anchorY - (padding + rowHeight / 2) * scale,
        parent.height - height * scale - edge))

    background: PopupSurface {
        radius: popup.nav.phone ? 0 : Skin.radius.menu

        // Рисуем выступ поверх кнопки. Он остаётся за пределами Popup, поэтому
        // повторный щелчок по значку обрабатывается как нажатие снаружи.
        PopupSurface {
            visible: !popup.nav.phone && !!popup.trigger && y >= 0 && y + height <= parent.height
            x: -(popup.railWidth + Skin.sizes.button) / 2
            y: (popup.anchorY - popup.y) / popup.scale - height / 2
            width: -x + Skin.sizes.border
            height: popup.rowHeight
            radius: Skin.radius.button
            topRightRadius: 0
            bottomRightRadius: 0

            Rectangle {
                anchors.right: parent.right
                anchors.verticalCenter: parent.verticalCenter
                width: Skin.sizes.border
                height: parent.height - 2 * Skin.sizes.border
                color: parent.color
            }
            Glyph {
                anchors.verticalCenter: parent.verticalCenter
                x: (Skin.sizes.button - width) / 2
                name: "tools"
                size: Skin.sizes.iconButton
                ink: Skin.colors.accent
            }
        }
    }
    Overlay.modal: Rectangle { color: popup.nav.phone ? Skin.colors.base : Skin.colors.menuShade }

    /**
     * Центр первой строки совпадает с кнопкой, пока снизу есть место.
     * При открытии мышью рамка навигации появится только после нажатия стрелки.
     */
    function show(kind, source) {
        const keyboard = source.visualFocus

        group = kind
        trigger = source
        anchorY = source.mapToItem(parent, 0, source.height / 2).y
        search.clear()

        const active = nav.phone ? -1 : entries.findIndex(item => item.id === nav.section)

        open()
        list.currentIndex = nav.phone || keyboard ? Math.max(0, active) : active
        list.positionViewAtBeginning()

        if (active >= 0) {
            list.positionViewAtIndex(active, ListView.Contain)
        }

        list.forceActiveFocus()
    }

    onEntriesChanged: {
        if (visible && !nav.phone && !entries.length) {
            close()
        }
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
            visible: popup.nav.phone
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
            visible: popup.nav.phone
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
            boundsBehavior: popup.nav.phone ? Flickable.DragAndOvershootBounds : Flickable.StopAtBounds
            keyNavigationWraps: !popup.nav.phone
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
                readonly property int count: popup.nav.count(modelData.id)
                readonly property bool active: [popup.nav.tool, popup.nav.section].includes(modelData.id)
                objectName: "entry-" + modelData.id
                width: list.width
                height: popup.rowHeight
                leftPadding: popup.nav.phone ? Skin.space.lg : Skin.space.row
                rightPadding: popup.nav.phone ? Skin.space.sidebar : Skin.space.row
                hoverEnabled: !Skin.touch
                Accessible.name: modelData.title
                Accessible.selected: active
                ToolTip.visible: !popup.nav.phone && label.truncated && hovered
                ToolTip.text: Format.tooltip(modelData.title)
                ToolTip.delay: Skin.motion.hint
                onClicked: list.select(index)
                background: ActionSurface {
                    control: button
                    selected: button.active
                    radius: Skin.radius.choice
                    focused: button.visualFocus || (button.ListView.isCurrentItem && list.activeFocus
                        && (popup.nav.phone || !button.active))
                }
                contentItem: RowLayout {
                    spacing: popup.nav.phone ? Skin.space.itemInset : Skin.space.row
                    Glyph {
                        name: button.modelData.symbol
                        ink: button.active ? Skin.colors.accent : Skin.colors.soft
                    }
                    Caption {
                        id: label
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        text: button.modelData.title
                        color: button.active ? Skin.colors.accent : Skin.colors.ink
                        font.pixelSize: Skin.text.label
                    }
                    Caption {
                        visible: popup.nav.phone || !!button.count
                        text: String(button.count || "")
                        color: Skin.colors.accent
                    }
                }
            }
        }
    }
}
