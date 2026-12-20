pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

RowLayout {
    id: picker
    required property var draft
    required property var labels
    property string prefix: ""
    signal pick(int index)

    spacing: Skin.space.tiny
    Repeater {
        model: Skin.options.tints
        AbstractButton {
            id: swatch
            required property int index
            required property string modelData
            objectName: picker.prefix + "tint-" + index
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            implicitWidth: Skin.sizes.button
            implicitHeight: Skin.sizes.navigation
            Accessible.name: picker.labels[modelData]
            Accessible.checked: picker.draft.tint === index && !picker.draft.customAccent
            ToolTip.visible: hovered
            ToolTip.delay: Skin.motion.hint
            ToolTip.text: Accessible.name
            onClicked: picker.pick(index)
            Dot {
                anchors.centerIn: parent
                width: swatch.width < Skin.sizes.swatch ? Skin.sizes.smallSwatch : Skin.sizes.swatch
                color: Skin.colors.accents[swatch.index]
                border.color: swatch.visualFocus ? Skin.colors.ink : color
                Glyph {
                    anchors.centerIn: parent
                    name: "check"
                    visible: swatch.Accessible.checked
                    ink: Skin.colors.accentInk
                }
            }
        }
    }
}
