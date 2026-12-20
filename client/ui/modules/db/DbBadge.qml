pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: tag
    required property string label
    property color tone: Skin.colors.accent
    color: Qt.alpha(tone, .13)
    radius: Skin.radius.sm
    implicitWidth: caption.implicitWidth + Skin.space.compact * 2
    implicitHeight: caption.implicitHeight + Skin.space.xs
    Caption {
        id: caption
        anchors.centerIn: parent
        color: tag.tone
        font.pixelSize: Skin.text.overline
        font.weight: Skin.text.bold
        font.letterSpacing: Skin.text.tracking
        text: tag.label
    }
}
