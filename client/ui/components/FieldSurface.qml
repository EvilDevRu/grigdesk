import QtQuick
import "../theme"

Rectangle {
    property bool focused: false
    property bool highlighted: false
    property bool invalid: false

    radius: Skin.radius.field
    color: highlighted ? Skin.colors.hover : Skin.colors.base
    border.width: Skin.sizes.border
    border.color: invalid ? Skin.colors.warn : focused ? Skin.colors.accent : Skin.colors.line
}
