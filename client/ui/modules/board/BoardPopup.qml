pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Popup {
    id: popup
    property real top: 0
    property real left: 0
    property Item trigger: null
    property real targetWidth: Skin.sizes.taskTools
    readonly property real edge: Skin.space.md * scale

    parent: Overlay.overlay
    scale: Skin.zoom
    modal: true
    focus: true
    transformOrigin: Popup.TopLeft
    padding: Skin.space.lg
    width: Math.min(targetWidth, (parent.width - edge * 2) / scale)
    height: Math.min(contentItem.implicitHeight + padding * 2, (parent.height - edge * 2) / scale)
    x: Math.max(edge, Math.min(left, parent.width - width * scale - edge))
    y: Math.max(edge, Math.min(top, parent.height - height * scale - edge))
    background: PopupSurface {}
    Overlay.modal: Rectangle { color: "transparent" }

    // Переводим координаты кнопки в систему верхнего слоя окна.
    // Кнопку запоминаем, чтобы вернуть ей фокус после закрытия меню.
    function show(item) {
        trigger = item
        const point = item.mapToItem(parent, 0, item.height + Skin.space.sm)
        left = point.x
        top = point.y
        open()
    }

    onClosed: {
        if (trigger && trigger.visible) {
            trigger.forceActiveFocus()
        }
        trigger = null
    }
}
