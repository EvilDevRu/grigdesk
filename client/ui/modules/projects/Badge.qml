import QtQuick
import "../../components"
import "../../theme"

Rectangle {
    id: label
    required property string labelText
    property color tone: Skin.colors.accent
    property bool subtle: false
    implicitWidth: caption.implicitWidth + Skin.space.panel
    implicitHeight: Skin.space.xxl
    radius: Skin.radius.badge
    color: Qt.alpha(tone, subtle ? 0.08 : 0.13)
    Caption {
        id: caption
        anchors.centerIn: parent
        text: label.labelText
        color: label.tone
        font.pixelSize: Skin.text.meta
        font.weight: Skin.text.strong
    }
}
