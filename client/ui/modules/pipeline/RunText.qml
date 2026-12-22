import QtQuick
import "../../components"
import "../../theme"

Caption {
    property bool heading: false
    property bool compact: false
    width: parent.width
    wrapMode: Text.Wrap
    elide: Text.ElideNone
    lineHeight: Skin.text.reading
    font.weight: heading ? Skin.text.strong : Skin.text.regular
    font.pixelSize: compact ? Skin.text.body : heading ? Skin.text.compactTitle : Skin.text.label
    color: heading ? Skin.colors.ink : Skin.colors.soft
}
