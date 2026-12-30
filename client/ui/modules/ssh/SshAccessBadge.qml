pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import "../../components"
import "../../services"
import "../../theme"

Glyph {
    required property var session
    required property var labels

    readonly property bool automatic: session?.agentAutoApprove === true
    readonly property bool hovered: hover.hovered
    readonly property string description: automatic ? labels.sshAutoApproveHint : labels.sshShared

    visible: session?.agentAllowed === true
    name: automatic ? "bolt" : "shield"
    size: Skin.sizes.iconSmall
    ink: automatic ? Skin.colors.warn : Skin.colors.pending
    Accessible.name: description
    ToolTip.visible: hovered
    ToolTip.text: Format.tooltip(description)
    ToolTip.delay: Skin.motion.hint

    HoverHandler {
        id: hover
    }
}
