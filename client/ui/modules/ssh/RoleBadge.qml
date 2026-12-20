import QtQuick
import "../../components"
import "../../theme"

Rectangle {
    id: badge
    required property string role
    readonly property string name: role.toLowerCase()
    readonly property color tone: ["prod", "production"].includes(name) ? Skin.colors.pending
        : ["stage", "staging"].includes(name) ? Skin.colors.accents[1] : Skin.colors.muted

    implicitHeight: label.implicitHeight + Skin.space.xs
    implicitWidth: label.implicitWidth + Skin.space.sm * 2
    radius: Skin.radius.xs
    color: Qt.alpha(tone, 0.13)
    Caption {
        id: label
        anchors.centerIn: parent
        width: Math.max(0, parent.width - Skin.space.sm * 2)
        text: badge.role.toUpperCase()
        font.pixelSize: Skin.text.overline
        font.weight: Skin.text.bold
        font.letterSpacing: Skin.text.tracking
        color: badge.tone
    }
}
