pragma ComponentBehavior: Bound

import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../theme"

Popup {
    id: menu

    default property alias entries: items.data
    property rect anchor

    parent: Overlay.overlay
    transformOrigin: Popup.TopLeft
    scale: Skin.zoom
    implicitWidth: Skin.sizes.contextMenuWidth
    width: Math.min(implicitWidth, (parent.width - 2 * margins) / scale)
    height: Math.min(items.implicitHeight + 2 * padding, (parent.height - 2 * margins) / scale)
    x: Math.max(margins, Math.min(anchor.x, parent.width - width * scale - margins))
    y: {
        const bottom = parent.height - height * scale - margins
        const below = anchor.y + anchor.height
        const above = anchor.y - height * scale

        if (anchor.height && below > bottom && above >= margins) {
            return above
        }

        return Math.max(margins, Math.min(below, bottom))
    }
    margins: Skin.space.md
    padding: Skin.space.xs
    modal: true
    focus: true
    closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutside

    /**
     * Сначала измеряем видимые пункты, затем переводим точку вызова в слой окна.
     * У кнопки выравниваем правый край, у текста оставляем строку над или под меню.
     */
    function openAt(trigger, point = null, keyboard = false, line = Qt.rect(0, 0, 0, 0)) {
        items.ensurePolished()
        const local = point ?? Qt.point(trigger.width - width, trigger.height)
        const top = line.height ? line.y - Skin.space.xs : local.y
        const span = line.height ? line.height + 2 * Skin.space.xs : 0

        anchor = trigger.mapToItem(parent, local.x, top, 0, span)
        scroll.contentY = 0
        open()
        scroll.forceActiveFocus()
        if (keyboard) {
            moveFocus(1)
        }
    }

    /**
     * Стрелки обходят только доступные действия. Если меню открыто мышью,
     * первый шаг выбирает верхнюю или нижнюю команду по направлению.
     */
    function moveFocus(step) {
        const choices = Array.from(items.children).filter(item =>
            item instanceof ActionMenuItem && item.visible && item.enabled)
        if (!choices.length) {
            return
        }

        const index = choices.findIndex(item => item.activeFocus)
        const start = index < 0 && step < 0 ? 0 : index
        const next = choices[(start + step + choices.length) % choices.length]
        next.forceActiveFocus(Qt.TabFocusReason)
    }

    /**
     * После переноса подписей в узком окне координаты команд меняются.
     * При новой раскладке доводим прокрутку только до края выбранного пункта.
     */
    function revealFocus() {
        const action = scroll.focused
        if (!action || action.parent !== items) {
            return
        }

        const bottom = action.y + action.height - scroll.height
        scroll.contentY = Math.max(0, Math.min(action.y, Math.max(scroll.contentY, bottom)))
    }

    Overlay.modal: Rectangle {
        color: Qt.alpha(Skin.colors.menuShade, 0.16)
    }
    background: Item {
        // Мягкая тень без шейдера нужна и при программной отрисовке Qt.
        Repeater {
            id: shadow
            model: Skin.space.lg
            delegate: Rectangle {
                required property int index
                readonly property real spread: index + 1
                readonly property real falloff: 1 - index / shadow.model
                x: -spread
                y: -Math.floor(spread / 2)
                width: parent.width + 2 * spread
                height: parent.height + 2 * spread
                radius: face.radius + spread
                color: Qt.alpha(Skin.colors.modalShade, falloff * (Skin.colors.light ? 0.026 : 0.068))
            }
        }
        PopupSurface {
            id: face
            anchors.fill: parent
            color: Skin.colors.light ? Skin.colors.base : Skin.colors.panel
            border.color: Qt.tint(color, Qt.alpha(Skin.colors.muted, 0.22))
            radius: Skin.radius.menu
        }
    }

    contentItem: Flickable {
        id: scroll
        // Qt может провести Tab между кнопками самостоятельно, минуя Keys у списка.
        readonly property Item focused: menu.visible ? Window.activeFocusItem : null

        Accessible.role: Accessible.PopupMenu
        contentWidth: width
        contentHeight: items.implicitHeight
        boundsBehavior: Flickable.StopAtBounds
        clip: true
        ScrollBar.vertical: ScrollBar {}
        Keys.onDownPressed: menu.moveFocus(1)
        Keys.onUpPressed: menu.moveFocus(-1)
        Keys.onTabPressed: menu.moveFocus(1)
        Keys.onBacktabPressed: menu.moveFocus(-1)
        onFocusedChanged: menu.revealFocus()
        onContentHeightChanged: if (menu.visible) {
            Qt.callLater(menu.revealFocus)
        }
        onHeightChanged: if (menu.visible) {
            Qt.callLater(menu.revealFocus)
        }

        ColumnLayout {
            id: items
            width: parent.width
            spacing: 0
        }
    }
}
