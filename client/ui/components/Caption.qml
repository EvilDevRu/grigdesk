import QtQuick
import "../theme"

Text {
    textFormat: Text.PlainText
    color: Skin.colors.ink
    font.family: Skin.text.family
    font.weight: Skin.text.regular
    font.pixelSize: Skin.text.body
    elide: Text.ElideRight
    verticalAlignment: Text.AlignVCenter
}
