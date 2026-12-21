pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: field
    required property string label
    property string hint: ""
    property bool invalid: false

    Layout.fillWidth: true
    Layout.minimumWidth: 0
    spacing: Skin.space.sm

    RowLayout {
        Layout.fillWidth: true
        spacing: Skin.space.sm
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: field.label
            color: Skin.colors.soft
            font.pixelSize: Skin.text.label
            font.weight: Skin.text.medium
            wrapMode: Text.Wrap
        }
        Caption {
            visible: !!field.hint
            text: field.hint
            color: field.invalid ? Skin.colors.warn : Skin.colors.muted
            font.pixelSize: Skin.text.caption
        }
    }
}
