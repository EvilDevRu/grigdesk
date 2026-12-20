import QtQuick
import QtQuick.Controls.Basic
import "../theme"

Popup {
    id: pane
    property int targetWidth: 540
    property int targetHeight: 540
    readonly property real availableWidthUnits: parent.width / Skin.zoom
    readonly property real availableHeightUnits: parent.height / Skin.zoom
    readonly property bool narrow: availableWidthUnits < 650
    scale: Skin.zoom
    parent: Overlay.overlay
    anchors.centerIn: parent
    width: narrow ? availableWidthUnits : Math.min(targetWidth, availableWidthUnits - 40)
    height: narrow ? availableHeightUnits : Math.min(targetHeight, availableHeightUnits - 44)
    padding: narrow ? 14 : 22
    modal: true
    focus: true
    closePolicy: Popup.CloseOnEscape
    Overlay.modal: Rectangle { color: "#99050912" }
    background: Rectangle {
        color: Skin.side
        border.color: Skin.line
        radius: pane.narrow ? 0 : 17
    }
}
