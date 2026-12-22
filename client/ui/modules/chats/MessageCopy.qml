pragma ComponentBehavior: Bound
import QtQuick
import "../../components"
import "../../theme"

DeskButton {
    id: action
    required property var desk
    required property string source
    property bool withText: false
    property string label: desk.labels.copy

    implicitHeight: Skin.touch ? Skin.sizes.button : Skin.sizes.avatarSmall
    flatStyle: true
    iconSize: Skin.sizes.iconSmall
    symbol: copied.running ? "check" : "copy"
    description: copied.running ? desk.labels.copied : label
    text: withText ? description : ""
    font.pixelSize: Skin.text.caption
    onClicked: {
        desk.readers.history.copy(source)
        copied.restart()
    }
    Timer {
        id: copied
        interval: Skin.motion.copied
    }
}
