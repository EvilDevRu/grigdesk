import QtQuick
import "../../components"
import "../../theme"

Rectangle {
    id: mark
    implicitWidth: Skin.sizes.avatarRow
    implicitHeight: implicitWidth
    radius: width / 2
    color: Skin.colors.telegram

    Glyph {
        pathData: "M2 12L22 3L18 21L11 16L8 20V14L19 6L6 13Z"
        strokeWidth: 0
        ink: Skin.colors.closeInk
        size: Math.round(mark.width * 0.72)
        anchors.centerIn: parent
    }
}
