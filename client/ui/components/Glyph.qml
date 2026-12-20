import QtQuick
import "../theme"

Item {
    id: icon
    property string name: ""
    property color ink: Skin.soft
    property int size: 18
    implicitWidth: size
    implicitHeight: size
    Image {
        anchors.fill: parent
        sourceSize: Qt.size(icon.size * 3, icon.size * 3)
        source: !Symbols.paths[icon.name] ? "" : "data:image/svg+xml;utf8," + encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="'
        + icon.ink + '" stroke-width="' + (icon.name === "more" ? 3.2 : 1.6)
        + '" stroke-linecap="round" stroke-linejoin="round">'
        + '<path d="' + Symbols.paths[icon.name] + '"/></svg>')
    }
}
