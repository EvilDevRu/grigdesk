pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Flickable {
    id: view
    default property alias fields: content.data
    property int gap: Skin.space.lg
    contentHeight: content.implicitHeight + Skin.space.md
    contentWidth: width
    clip: true
    boundsBehavior: Flickable.StopAtBounds
    flickableDirection: Flickable.VerticalFlick
    ScrollBar.vertical: ScrollBar {}

    ColumnLayout {
        id: content
        width: view.width - Skin.space.sm
        spacing: view.gap
    }
}
