import QtQuick
import QtQuick.Controls.Basic
import "../theme"

Popup {
    id: pane
    property real cornerRadius: Skin.radius.dialog
    property int targetWidth: 540
    property int targetHeight: 540
    readonly property real availableWidthUnits: parent.width / Skin.zoom
    readonly property real availableHeightUnits: parent.height / Skin.zoom
    readonly property bool narrow: availableWidthUnits < Skin.limits.sheet
    scale: Skin.zoom
    parent: Overlay.overlay
    anchors.centerIn: parent
    width: narrow ? availableWidthUnits : Math.min(targetWidth, availableWidthUnits - 40)
    height: narrow ? availableHeightUnits : Math.min(targetHeight, availableHeightUnits - 44)
    padding: narrow ? Skin.space.panel : Skin.space.sheet
    modal: true
    focus: true
    closePolicy: Popup.CloseOnEscape
    Overlay.modal: Rectangle { color: Skin.colors.modalShade }
    background: PopupSurface {
        radius: pane.narrow ? 0 : pane.cornerRadius
    }
}
