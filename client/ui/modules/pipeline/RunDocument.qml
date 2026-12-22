import QtQuick
import "../../theme"

TextEdit {
    id: body
    required property var panel
    required property string source
    readonly property bool formatted: source.length < 120000
    width: parent.width
    readOnly: true
    selectByMouse: true
    wrapMode: TextEdit.Wrap
    textFormat: formatted ? TextEdit.RichText : TextEdit.PlainText
    text: formatted ? panel.host.reader.markdown(source, Skin.text.label) : source
    font.pixelSize: Skin.text.label
    font.family: Skin.text.family
    color: Skin.colors.soft
    selectionColor: Skin.colors.accent
    selectedTextColor: Skin.colors.accentInk
}
