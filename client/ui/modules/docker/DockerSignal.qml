import QtQuick
import "../../theme"

Rectangle {
    property bool running: true
    property bool problem: false
    implicitWidth: Skin.sizes.dot + Skin.sizes.border
    implicitHeight: implicitWidth
    radius: running ? width / 2 : Skin.radius.mark
    color: problem ? Skin.colors.pending : running ? Skin.colors.ok : "transparent"
    border.width: running || problem ? 0 : Skin.sizes.border
    border.color: Skin.colors.muted
}
