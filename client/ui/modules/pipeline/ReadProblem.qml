pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

RowLayout {
    id: problem
    required property var panel
    required property var channel
    signal again()
    width: parent.width
    visible: !!channel.error || channel.busy && !channel.display
    spacing: Skin.space.md
    Caption {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        color: problem.channel.error ? Skin.colors.warn : Skin.colors.muted
        wrapMode: Text.Wrap
        text: problem.channel.error ? problem.panel.labels[problem.panel.writer.reason(problem.channel.error)]
            || problem.panel.labels.invalid : problem.panel.labels.loading
    }
    DeskButton {
        visible: !!problem.channel.error
        text: problem.panel.labels.reload
        onClicked: problem.again()
    }
}
