import QtQuick
import "../theme"

Rectangle {
    id: track
    required property real value
    property bool indeterminate: false
    property string description: ""
    readonly property real fraction: Math.min(1, Math.max(0, value))
    property color fill: Skin.colors.accent

    implicitHeight: Skin.sizes.progress
    color: Skin.colors.line
    radius: Skin.radius.xs
    Accessible.role: Accessible.ProgressBar
    Accessible.name: indeterminate ? description : Math.floor(fraction * 100) + "%"

    Rectangle {
        property real position: 0
        height: parent.height
        width: track.width * (track.indeterminate ? 1 / 3 : track.fraction)
        x: track.indeterminate ? (track.width - width) * (Skin.motion.speed ? position : 0.5) : 0
        color: track.fill
        radius: track.radius
        SequentialAnimation on position {
            running: track.indeterminate && track.visible && Skin.motion.speed > 0
            loops: Animation.Infinite
            NumberAnimation {
                from: 0
                to: 1
                duration: Skin.motion.pulse
                easing.type: Easing.InOutSine
            }
            NumberAnimation {
                from: 1
                to: 0
                duration: Skin.motion.pulse
                easing.type: Easing.InOutSine
            }
        }
        Behavior on width {
            enabled: !track.indeterminate && Skin.motion.feedback > 0
            NumberAnimation { duration: Skin.motion.feedback }
        }
    }
}
