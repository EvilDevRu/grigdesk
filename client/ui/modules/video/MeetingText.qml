pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import "../../components"
import "../../theme"

TextArea {
    id: editor

    wrapMode: TextEdit.Wrap
    textFormat: TextEdit.PlainText
    selectByMouse: true
    color: Skin.colors.ink
    placeholderTextColor: Skin.colors.muted
    selectionColor: Skin.colors.accent
    selectedTextColor: Skin.colors.accentInk
    font.pixelSize: Skin.text.label
    font.family: Skin.text.family
    font.weight: Skin.text.regular
    padding: Skin.space.lg
    background: FieldSurface {
        color: Skin.colors.side
        focused: editor.activeFocus
    }
}
