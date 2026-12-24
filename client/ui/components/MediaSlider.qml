import QtQuick
import QtQuick.Controls.Basic
import "../theme"

// Дорожка без анимации успевает за ползунком и при перетаскивании,
// и при перемотке в другую часть длинной записи.
Slider {
    id: slider
    property bool muted: false

    background: Item {
        x: slider.leftPadding
        y: (slider.height - height) / 2
        width: slider.availableWidth
        height: Skin.sizes.mark

        Rectangle {
            anchors.fill: parent
            radius: height / 2
            color: Skin.colors.line
        }
        Rectangle {
            width: parent.width * slider.visualPosition
            height: parent.height
            radius: height / 2
            color: slider.muted ? Skin.colors.muted : Skin.colors.accent
        }
    }
    handle: Rectangle {
        x: slider.leftPadding + slider.visualPosition * (slider.availableWidth - width)
        y: (slider.height - height) / 2
        implicitWidth: slider.pressed || slider.visualFocus ? Skin.sizes.iconArrow : Skin.sizes.dot
        implicitHeight: implicitWidth
        radius: width / 2
        color: slider.muted ? Skin.colors.muted : Skin.colors.ink
    }
}
