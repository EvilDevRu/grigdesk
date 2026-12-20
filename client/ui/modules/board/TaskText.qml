pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import "../../components"
import "../../theme"

ScrollView {
    id: edit
    required property string label
    required property string fieldName
    property alias text: field.text

    implicitHeight: Skin.sizes.taskEditor
    clip: true
    ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
    background: FieldSurface { focused: field.activeFocus }
    TextArea {
        id: field
        objectName: edit.fieldName
        placeholderText: edit.label
        Accessible.name: placeholderText
        textFormat: TextEdit.PlainText
        wrapMode: TextEdit.Wrap
        selectByMouse: true
        color: Skin.colors.ink
        font.pixelSize: Skin.text.body
        font.family: Skin.text.family
        placeholderTextColor: Skin.colors.muted
        padding: Skin.space.lg
        selectionColor: Skin.colors.accent
        selectedTextColor: Skin.colors.accentInk
        background: Item {}
    }
}
