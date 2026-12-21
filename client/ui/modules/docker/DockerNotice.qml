import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

RowLayout {
    id: note
    required property var pane
    readonly property var writer: pane.writer
    readonly property var labels: pane.labels
    readonly property bool report: !!writer.result?.report || !!writer.result?.results
    readonly property string problem: writer.problem
    readonly property bool unsure: ["offline", "invalid", "dockerTimeout"].includes(problem)

    visible: writer.running || !!writer.result
    Layout.leftMargin: pane.inset
    Layout.rightMargin: Skin.space.md
    spacing: Skin.space.sm

    Caption {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        Layout.topMargin: Skin.space.md
        Layout.bottomMargin: Skin.space.md
        color: note.problem ? Skin.colors.warn : note.writer.running ? Skin.colors.pending : Skin.colors.ok
        wrapMode: Text.Wrap
        text: note.writer.running ? note.labels.dockerWorking : note.unsure ? note.labels.dockerUncertain
            : note.problem ? note.labels[note.problem] || note.labels.invalid : note.labels.dockerDone
    }
    DeskButton {
        visible: note.report
        symbol: "info"
        flatStyle: true
        description: note.labels.dockerReport
        onClicked: note.pane.confirm.report()
    }
    DeskButton {
        visible: !note.writer.running
        symbol: "close"
        flatStyle: true
        description: note.labels.close
        onClicked: note.writer.result = null
    }
}
