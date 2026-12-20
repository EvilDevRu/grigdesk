import QtQuick
import "../theme"

Item {
    id: icon
    property string name: ""
    property bool filled: false
    property color ink: Skin.colors.soft
    property int size: Skin.sizes.icon
    property int rasterSize: size * 3
    property string pathData: Symbols.paths[name] || ""
    property string viewBox: "0 0 24 24"
    property real strokeWidth: name === "more" ? Skin.sizes.strongStroke : Skin.sizes.stroke

    readonly property string paint: strokeWidth
        ? 'fill="' + (filled ? ink : "none") + '" stroke="' + ink
            + '" stroke-width="' + strokeWidth + '"'
        : 'fill="' + ink + '" fill-rule="evenodd"'
    readonly property bool ready: picture.status === Image.Ready

    implicitWidth: size
    implicitHeight: size

    Image {
        id: picture
        anchors.fill: parent
        sourceSize: Qt.size(icon.rasterSize, icon.rasterSize)
        source: !icon.pathData ? "" : "data:image/svg+xml;utf8," + encodeURIComponent(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + icon.viewBox + '" ' + icon.paint
            + ' stroke-linecap="round" stroke-linejoin="round">'
            + '<path d="' + icon.pathData + '"/></svg>')
    }
}
