pragma ComponentBehavior: Bound
import QtQuick
import "../../components"
import "../../theme"

Rectangle {
    id: badge
    required property int count
    property bool selected: false
    implicitHeight: Skin.sizes.taskBadge
    implicitWidth: Math.max(implicitHeight, label.implicitWidth + Skin.space.row)
    radius: Skin.radius.sm
    color: selected ? Skin.colors.active : Skin.colors.hover
    Caption {
        id: label
        anchors.centerIn: parent
        text: badge.count
        color: badge.selected ? Skin.colors.accent : Skin.colors.soft
        font.pixelSize: Skin.text.meta
    }
}
