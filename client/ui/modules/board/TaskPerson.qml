pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Rectangle {
    id: avatar
    required property var task
    required property var labels
    readonly property bool mine: task.roles.includes("mine")
    readonly property string name: mine ? labels.boardYou : task.responsible || ""
    readonly property color ink: mine ? Skin.colors.accent
        : Skin.colors.accents[name ? name.charCodeAt(0) % Skin.colors.accents.length : 0]
    implicitWidth: Skin.sizes.avatarSmall
    implicitHeight: implicitWidth
    radius: height / 2
    color: Qt.alpha(ink, 0.13)
    Accessible.name: name
    HoverHandler { id: hover }
    ToolTip.visible: hover.hovered && !!name
    ToolTip.delay: Skin.motion.hint
    ToolTip.text: Format.tooltip(name)
    Caption {
        anchors.centerIn: parent
        text: avatar.mine ? avatar.labels.boardMe
            : avatar.name.split(/\s+/).slice(0, 2).map(word => word.charAt(0)).join("").toUpperCase() || "—"
        font.pixelSize: Skin.text.meta
        font.weight: Skin.text.strong
        color: avatar.ink
    }
}
