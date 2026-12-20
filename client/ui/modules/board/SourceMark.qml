pragma ComponentBehavior: Bound
import QtQuick
import "../../components"
import "../../theme"

Rectangle {
    id: tile
    required property var sourceInfo
    property int size: Skin.sizes.taskSource
    readonly property string name: sourceInfo?.name || ""
    readonly property color ink: Skin.colors.accents[[2, 1, 4, 3][(sourceInfo?.index ?? 0) % 4]]

    implicitWidth: size
    implicitHeight: size
    radius: Skin.radius.sm
    color: sourceInfo?.logoUrl ? "transparent" : Qt.alpha(ink, 0.13)

    Image {
        id: logo
        anchors.fill: parent
        source: tile.sourceInfo?.logoUrl || ""
        sourceSize: Qt.size(tile.size * 2, tile.size * 2)
        fillMode: Image.PreserveAspectFit
    }
    Caption {
        visible: logo.status !== Image.Ready
        anchors.centerIn: parent
        text: tile.name.slice(0, 1).toUpperCase()
        font.pixelSize: tile.size * Skin.text.initialsRatio
        font.weight: Skin.text.bold
        color: tile.ink
    }
}
