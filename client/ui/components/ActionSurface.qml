import QtQuick
import QtQuick.Templates as T
import "../theme"

Rectangle {
    required property T.AbstractButton control
    property bool selected: false
    property bool primary: false
    property color primaryColor: Skin.colors.accent
    property color outline: "transparent"
    property bool highlighted: control.hovered || control.down
    property bool refreshing: false
    property bool focused: control.visualFocus || (keyboardFocus && (refreshing || control.activeFocus))
    property color hoverColor: Skin.colors.hover
    property color idle: "transparent"

    // При временном запрете Qt сохраняет focus, но стирает причину его получения.
    // Удерживаем только рамку. Переход пользователя на другой элемент отменяет её.
    property bool keyboardFocus: false
    readonly property int focusOrigin: control.focus ? control.focusReason : -1
    onFocusOriginChanged: {
        if (focusOrigin !== Qt.OtherFocusReason || control.enabled) {
            keyboardFocus = control.focus && control.visualFocus
        }
    }

    radius: Skin.radius.button
    color: primary ? primaryColor : selected ? Skin.colors.active
        : highlighted ? hoverColor : idle
    border.width: focused || outline.a > 0 ? Skin.sizes.border : 0
    border.color: !focused ? outline : primary ? Skin.colors.accentInk : Skin.colors.accent

    Behavior on color {
        enabled: Skin.motion.feedback > 0
        ColorAnimation { duration: Skin.motion.feedback }
    }
}
