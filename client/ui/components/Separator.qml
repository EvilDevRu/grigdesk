import QtQuick
import "../theme"

Rectangle {
    property bool vertical: false

    implicitHeight: vertical ? Skin.sizes.separator : Skin.sizes.border
    implicitWidth: vertical ? Skin.sizes.border : Skin.sizes.separator
    color: Skin.colors.line
}
