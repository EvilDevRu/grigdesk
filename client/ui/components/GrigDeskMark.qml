pragma ComponentBehavior: Bound
import QtQuick
import "../theme"

Item {
    id: mark
    property bool lightSurface: Skin.colors.light

    implicitWidth: Skin.sizes.machineIcon
    implicitHeight: implicitWidth

    Image {
        anchors.centerIn: parent
        anchors.alignWhenCentered: false
        width: Math.min(mark.width, mark.height)
        height: width
        source: mark.lightSurface ? "../../brand/swift-ink.svg" : "../../brand/swift.svg"
        sourceSize.width: Math.ceil(2 * width * Screen.devicePixelRatio)
        mipmap: true
    }
}
