import QtQuick
import "../components"
import "../theme"

DeskButton {
    id: button
    property bool mobile: false

    height: mobile ? Skin.sizes.startupAction : Skin.sizes.menuItem
    width: mobile ? parent.width : Math.min(implicitWidth, parent.width)
    cornerRadius: mobile ? Math.min(height / 2, Skin.radius.dialog * 1.5) : Skin.radius.button
    iconSize: mobile ? Skin.sizes.iconAction : Skin.sizes.iconButton
    font.pixelSize: mobile ? Skin.text.brand : Skin.text.label
    labelWeight: Skin.text.strong

    Rectangle {
        anchors.fill: parent
        visible: button.mobile && !button.primary && !button.flatStyle && !button.visualFocus
        radius: button.cornerRadius
        color: "transparent"
        border.color: Skin.colors.line
    }
}
