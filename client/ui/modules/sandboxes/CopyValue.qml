import QtQuick
import "../../components"
import "../../theme"

DeskButton {
    id: button
    required property var pane
    required property string value

    flatStyle: true
    enabled: !!value
    symbol: feedback.running ? "check" : "copy"
    description: feedback.running ? pane.labels.copied : pane.labels.copy
    ink: feedback.running ? Skin.colors.ok : Skin.colors.muted
    onValueChanged: feedback.stop()
    onClicked: {
        pane.host.reader.copy(value)
        feedback.restart()
    }
    Timer {
        id: feedback
        interval: Skin.motion.copied
    }
}
