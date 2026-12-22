import QtQuick
import "../../components"
import "../../theme"

Item {
    id: mark
    required property string channel
    implicitWidth: Skin.sizes.icon
    implicitHeight: implicitWidth

    TelegramMark {
        visible: mark.channel === "telegram"
        anchors.fill: parent
    }
    Glyph {
        visible: mark.channel !== "telegram"
        anchors.centerIn: parent
        size: mark.width
        name: mark.channel === "github" ? "github" : "inbox"
    }
}
