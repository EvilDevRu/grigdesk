pragma ComponentBehavior: Bound
import QtQuick
import "../theme"

Item {
    id: mark
    property color ink: Skin.colors.accent

    implicitWidth: Skin.sizes.machineIcon
    implicitHeight: implicitWidth

    Glyph {
        anchors.centerIn: parent
        anchors.alignWhenCentered: false
        width: Math.min(mark.width, mark.height)
        height: width
        rasterSize: Math.ceil(2 * width * Screen.devicePixelRatio)
        ink: mark.ink
        strokeWidth: 0
        viewBox: "0 0 256 256"
        pathData:
            "M16 40H79Q127 40 163 73.90L91.30 115.30Z M26 214L107.5 132.5L240 56L156.08 201.35L102 170.12Z"
    }
}
