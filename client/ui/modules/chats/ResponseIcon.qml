pragma ComponentBehavior: Bound
import QtQuick
import "../../components"
import "../../theme"

Item {
    id: icon
    required property string kind
    required property string value
    required property color ink

    readonly property int level: ["", "low", "medium", "high", "max"].indexOf(value)
    implicitWidth: Skin.sizes.iconButton
    implicitHeight: implicitWidth

    Glyph {
        visible: icon.kind === "speed"
        anchors.centerIn: parent
        size: Skin.sizes.iconButton
        name: !icon.value || icon.value === "standard" ? "gauge" : "bolt"
        ink: icon.ink
    }

    Row {
        visible: icon.kind === "effort"
        anchors.centerIn: parent
        height: icon.height
        spacing: Skin.space.micro
        Repeater {
            model: 4
            Rectangle {
                required property int index
                width: Skin.space.tiny
                height: Skin.space.tiny * index + Skin.space.tool
                y: icon.height - height - Skin.space.hairline
                color: icon.ink
                opacity: icon.level > index || ["xhigh", "persistent"].includes(icon.value) ? 1 : 0.32
                radius: Skin.radius.mark
            }
        }
    }
}
