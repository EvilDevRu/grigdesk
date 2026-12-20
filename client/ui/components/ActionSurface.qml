import QtQuick
import QtQuick.Templates as T
import "../theme"

Rectangle {
    required property T.AbstractButton control
    property bool selected: false
    property bool primary: false
    property bool highlighted: control.hovered || control.down
    property bool focused: control.visualFocus
    property color hoverColor: Skin.colors.hover
    property color idle: "transparent"

    radius: Skin.radius.button
    color: primary ? Skin.colors.accent : selected ? Skin.colors.active
        : highlighted ? hoverColor : idle
    border.width: focused ? Skin.sizes.border : 0
    border.color: primary ? Skin.colors.accentInk : Skin.colors.accent

    Behavior on color {
        enabled: Skin.motion.feedback > 0
        ColorAnimation { duration: Skin.motion.feedback }
    }
}
