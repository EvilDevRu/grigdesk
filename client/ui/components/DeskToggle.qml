import QtQuick
import QtQuick.Controls.Basic
import "../theme"

AbstractButton {
    id: toggle
    required property string label
    property bool compact: false

    implicitWidth: compact ? Skin.sizes.button : Skin.sizes.switchArea
    implicitHeight: compact ? Skin.sizes.button : Math.max(Skin.sizes.navigation, Skin.sizes.button)
    Accessible.name: label
    Accessible.role: Accessible.CheckBox
    Accessible.checked: checked
    opacity: enabled ? 1 : Skin.sizes.disabled
    background: Item {}
    contentItem: Item {
        Rectangle {
            anchors.centerIn: parent
            width: toggle.compact ? Skin.sizes.switchSlimWidth : Skin.sizes.switchWidth
            height: toggle.compact ? Skin.sizes.switchSlimHeight : Skin.sizes.switchHeight
            radius: height / 2
            color: toggle.checked ? Skin.colors.accent : Skin.colors.line
            border.color: toggle.visualFocus ? Skin.colors.ink : "transparent"
            Rectangle {
                width: parent.height - Skin.space.tiny * 2
                height: width
                radius: width / 2
                anchors.verticalCenter: parent.verticalCenter
                x: toggle.checked ? parent.width - width - Skin.space.tiny : Skin.space.tiny
                color: toggle.checked ? Skin.colors.accentInk : Skin.colors.muted

                Behavior on x {
                    enabled: Skin.motion.feedback > 0
                    NumberAnimation {
                        duration: Skin.motion.feedback
                        easing.type: Easing.OutCubic
                    }
                }
            }
        }
    }
}
