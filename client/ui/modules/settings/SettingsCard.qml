import QtQuick
import QtQuick.Layouts
import "../../theme"

Rectangle {
    id: card

    default property alias entries: group.data
    property int inset: Skin.space.panel
    property alias spacing: group.spacing
    implicitHeight: group.implicitHeight + 2 * inset
    Layout.fillWidth: true
    Layout.minimumWidth: 0
    color: Skin.colors.side
    radius: Skin.radius.lg
    border.color: Skin.colors.line

    ColumnLayout {
        id: group
        x: card.inset
        y: card.inset
        width: Math.max(0, card.width - card.inset * 2)
        spacing: Skin.space.lg
    }
}
