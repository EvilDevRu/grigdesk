pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

RowLayout {
    id: line
    property string symbol: ""
    property color ink: Skin.colors.muted
    property int size: Skin.text.caption
    required property string label
    property int lines: 1
    readonly property alias truncated: caption.truncated
    spacing: Skin.space.sm

    Glyph {
        visible: !!line.symbol
        name: line.symbol
        size: Skin.sizes.iconDetail
        ink: line.ink
    }
    Caption {
        id: caption
        maximumLineCount: line.lines
        wrapMode: line.lines > 1 ? Text.WordWrap : Text.NoWrap
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        text: line.label
        color: line.ink
        font.pixelSize: line.size
    }
}
