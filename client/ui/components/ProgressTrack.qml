import QtQuick
import "../theme"

Rectangle {
    id: track
    required property real value
    readonly property real fraction: Math.min(1, Math.max(0, value))
    property color fill: Skin.colors.accent

    implicitHeight: Skin.sizes.progress
    color: Skin.colors.line
    radius: Skin.radius.xs
    Accessible.role: Accessible.ProgressBar
    Accessible.name: Math.round(fraction * 100) + "%"

    Rectangle {
        height: parent.height
        width: track.width * track.fraction
        color: track.fill
        radius: track.radius
        Behavior on width {
            enabled: Skin.motion.feedback > 0
            NumberAnimation { duration: Skin.motion.feedback }
        }
    }
}
