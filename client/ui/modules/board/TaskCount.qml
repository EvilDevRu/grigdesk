pragma ComponentBehavior: Bound
import QtQuick
import "../../components"
import "../../theme"

Rectangle {
    id: badge
    required property int count
    property bool selected: false
    property int digits: 1
    property bool compact: false
    readonly property int padding: compact ? Skin.space.xs : Skin.space.row
    readonly property int reservedWidth: Math.max(implicitHeight, Math.ceil(reserve.advanceWidth) + padding)
    implicitHeight: Skin.sizes.taskBadge
    implicitWidth: Math.max(reservedWidth, label.implicitWidth + padding)
    radius: Skin.radius.sm
    color: selected ? Skin.colors.active : Skin.colors.hover
    TextMetrics {
        id: reserve
        font: label.font
        text: "8".repeat(badge.digits)
    }
    Caption {
        id: label
        anchors.centerIn: parent
        text: badge.count
        color: badge.selected ? Skin.colors.accent : Skin.colors.soft
        font.pixelSize: Skin.text.meta
    }
}
