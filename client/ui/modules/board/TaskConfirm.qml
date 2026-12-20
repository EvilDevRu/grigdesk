pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Sheet {
    id: prompt
    required property var board
    readonly property var labels: board.labels
    property var subject: null
    property string command: ""
    property string heading: ""
    readonly property var current: board.view.selected
    readonly property bool safe: !!subject && current?.uid === subject.uid
        && current.driver.generation === subject.driver.generation && current.kind === subject.kind
        && board.writable(current)

    targetWidth: Skin.sizes.taskDetail + Skin.space.gutter
    targetHeight: body.implicitHeight + padding * 2

    function show(row, kind, label) {
        subject = row
        command = kind
        heading = label
        open()
    }

    function invalidate(id) {
        if (subject?.driver.id === id) {
            close()
        }
    }

    onClosed: subject = null
    contentItem: ColumnLayout {
        id: body
        spacing: Skin.space.lg
        Caption {
            Layout.fillWidth: true
            text: prompt.heading
            font.pixelSize: Skin.text.panelTitle
            font.weight: Skin.text.strong
        }
        Caption {
            Layout.fillWidth: true
            text: prompt.subject ? prompt.subject.driver.name + "  " + prompt.subject.ref : ""
            color: Skin.colors.accent
        }
        Caption {
            Layout.fillWidth: true
            text: prompt.subject?.title || ""
            wrapMode: Text.Wrap
            maximumLineCount: 3
            font.weight: Skin.text.strong
        }
        Caption {
            Layout.fillWidth: true
            text: !prompt.board.feed.desk.localMode ? prompt.labels.boardDemoHint
                : prompt.command === "analyze" ? prompt.labels.boardAnalyzeHint : prompt.labels.boardWriteHint
            color: Skin.colors.soft
            wrapMode: Text.Wrap
            elide: Text.ElideNone
        }
        Item { Layout.fillHeight: true }
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.md
            DeskButton {
                objectName: "board-cancel"
                text: prompt.labels.cancel
                onClicked: prompt.close()
            }
            Item { Layout.fillWidth: true }
            DeskButton {
                objectName: "board-confirm"
                Layout.maximumWidth: prompt.availableWidth / 2
                text: prompt.heading
                enabled: prompt.safe
                primary: true
                onClicked: {
                    if (prompt.safe && prompt.board.act(prompt.current, prompt.command)) {
                        prompt.close()
                    }
                }
            }
        }
    }
}
