import QtQuick
import "../theme"

Item {
    id: icon
    property string name: ""
    property bool filled: false
    property color ink: Skin.colors.soft
    property int size: Skin.sizes.icon
    implicitWidth: size
    implicitHeight: size
    Image {
        anchors.fill: parent
        sourceSize: Qt.size(icon.size * 3, icon.size * 3)
        source: !Symbols.paths[icon.name] ? "" : "data:image/svg+xml;utf8," + encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="'
        + (icon.filled ? icon.ink : "none") + '" stroke="'
        + icon.ink + '" stroke-width="' + (icon.name === "more" ? Skin.sizes.strongStroke : Skin.sizes.stroke)
        + '" stroke-linecap="round" stroke-linejoin="round">'
        + '<path d="' + Symbols.paths[icon.name] + '"/></svg>')
    }
}
