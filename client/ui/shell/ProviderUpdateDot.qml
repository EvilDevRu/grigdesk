import QtQuick
import "../theme"

Rectangle {
    anchors.right: parent.right
    anchors.top: parent.top
    anchors.margins: -Skin.space.tiny
    width: Skin.sizes.dot + 2 * border.width
    height: width
    radius: width / 2
    color: Skin.colors.update
    border.color: Skin.colors.base
    border.width: Skin.sizes.border
}
