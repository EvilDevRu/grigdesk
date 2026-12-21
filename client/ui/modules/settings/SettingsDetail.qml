import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

GridLayout {
    id: detail
    required property string title
    required property string value
    property color ink: Skin.colors.ink

    Layout.fillWidth: true
    Layout.minimumWidth: 0
    Layout.minimumHeight: Skin.sizes.button
    columns: width < Skin.limits.boardCompact ? 1 : 2
    columnSpacing: Skin.space.xl
    rowSpacing: Skin.space.tiny
    Caption {
        Layout.fillWidth: true
        text: detail.title
        color: Skin.colors.muted
        wrapMode: Text.Wrap
    }
    Caption {
        Layout.maximumWidth: detail.columns === 1 ? detail.width : detail.width * 0.62
        Layout.fillWidth: true
        horizontalAlignment: detail.columns === 1 ? Text.AlignLeft : Text.AlignRight
        text: detail.value
        color: detail.ink
        wrapMode: Text.Wrap
        elide: Text.ElideNone
    }
}
