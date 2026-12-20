import QtQuick
import QtQuick.Layouts
import "../theme"

Rectangle {
    id: line
    required property string label
    required property bool narrow
    property alias control: field.data
    readonly property int controlWidth: narrow ? Skin.sizes.narrowField : Skin.sizes.formField

    Layout.fillWidth: true
    implicitHeight: Math.max(Skin.sizes.formRow, field.implicitHeight + Skin.space.sm)
    color: "transparent"

    RowLayout {
        anchors.fill: parent
        spacing: Skin.space.md
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: line.label
            wrapMode: Text.Wrap
            maximumLineCount: 2
        }
        RowLayout {
            id: field
            Layout.maximumWidth: line.controlWidth
            Layout.preferredWidth: line.controlWidth
        }
    }
    Separator {
        anchors.bottom: parent.bottom
        width: parent.width
    }
}
