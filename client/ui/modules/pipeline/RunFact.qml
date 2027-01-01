pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

RowLayout {
    id: pair
    required property string label
    required property string value
    property string symbol: ""
    property color tone: Skin.colors.ink
    property bool multiline: false
    width: parent.width
    visible: !!value
    spacing: Skin.space.md
    Glyph {
        name: pair.symbol
        visible: !!name
        ink: pair.tone
        size: Skin.sizes.iconDetail
    }
    Caption {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        text: pair.label
        font.pixelSize: Skin.text.label
        color: Skin.colors.muted
        wrapMode: pair.multiline ? Text.Wrap : Text.NoWrap
    }
    Caption {
        Layout.maximumWidth: pair.width * 0.62
        Layout.minimumWidth: 0
        text: pair.value
        font.pixelSize: Skin.text.label
        horizontalAlignment: Text.AlignRight
        color: pair.tone
        wrapMode: pair.multiline ? Text.Wrap : Text.NoWrap
    }
}
