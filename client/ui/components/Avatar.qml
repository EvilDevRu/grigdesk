import QtQuick
import "../theme"

Rectangle {
    id: tile
    required property string project
    required property string title
    property string icon: ""
    property int size: Skin.sizes.avatar
    property bool selected: false

    readonly property bool hasImage: picture.status === Image.Ready
    readonly property color tone: project
        ? Skin.colors.avatars[project.charCodeAt(0) % Skin.colors.avatars.length] : Skin.colors.muted

    implicitHeight: size
    implicitWidth: size
    color: hasImage ? "transparent" : Qt.alpha(tone, 0.13)
    border.width: selected ? Skin.sizes.emphasis : 0
    border.color: Skin.colors.accent
    radius: Skin.radius.avatar(size)

    Image {
        id: picture
        anchors.fill: parent
        anchors.margins: tile.border.width
        source: tile.project && tile.icon.startsWith("data:image/png;base64,") ? tile.icon : ""
        fillMode: Image.PreserveAspectFit
        mipmap: true
        visible: tile.hasImage
    }
    Glyph {
        visible: !tile.project
        anchors.centerIn: parent
        name: "folder"
    }
    Caption {
        visible: !!tile.project && !tile.hasImage
        anchors.centerIn: parent
        text: tile.title.charAt(0).toUpperCase()
        font.pixelSize: tile.size * Skin.text.initialsRatio
        font.weight: Skin.text.bold
        color: Skin.colors.light ? Skin.colors.ink : tile.tone
    }
}
