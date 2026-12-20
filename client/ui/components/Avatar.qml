import QtQuick
import "../theme"

Rectangle {
    id: tile
    required property string project
    required property string title
    property int size: 34
    property bool selected: false
    readonly property color tone: project ? ["#ef91b2", "#80b9fc", "#f5b477", "#71d0c0", "#afa6ff"]
        [project.charCodeAt(0) % 5] : Skin.muted

    implicitHeight: size
    implicitWidth: size
    color: Qt.alpha(tone, 0.13)
    border.width: selected ? 2 : 0
    border.color: Skin.accent
    radius: size / 3.6
    Glyph {
        visible: !tile.project
        anchors.centerIn: parent
        name: "folder"
    }
    Caption {
        visible: !!tile.project
        anchors.centerIn: parent
        text: tile.title.charAt(0).toUpperCase()
        font.pixelSize: tile.size * 0.43
        font.weight: Font.Bold
        color: Skin.light ? Skin.ink : tile.tone
    }
}
