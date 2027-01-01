pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

RowLayout {
    id: bar
    required property var pane
    readonly property var feed: pane.feed
    readonly property var labels: pane.labels
    readonly property var names: feed.available.filter(name => name !== "runners")
    spacing: pane.small ? Skin.space.xs : Skin.space.md

    TextMetrics {
        id: changesLabel
        font.family: Skin.text.family
        font.pixelSize: bar.pane.small ? Skin.text.body : Skin.text.label
        font.weight: Skin.text.tab
        text: bar.pane.fmt.tabs.changes + "  8888"
    }

    Flickable {
        id: holder
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        Layout.leftMargin: bar.pane.readingInset - Skin.space.md
        Layout.preferredHeight: Skin.sizes.shortRow
        contentWidth: tabs.width
        contentHeight: height
        boundsBehavior: Flickable.StopAtBounds
        flickableDirection: Flickable.HorizontalFlick
        clip: true
        ScrollBar.horizontal: StripBar {
            policy: holder.moving ? ScrollBar.AsNeeded : ScrollBar.AlwaysOff
        }
        Row {
            id: tabs
            height: parent.height
            spacing: bar.pane.small ? Skin.space.micro : Skin.space.lg
            Repeater {
                model: SnapshotModel {
                    rows: bar.names
                    keyFor: name => name
                }
                DeskButton {
                    id: tab
                    required property string rowData
                    readonly property bool changes: rowData === "changes"
                    readonly property int count: bar.feed.diff?.files?.length || 0
                    objectName: "pipeline-tab-" + rowData
                    height: tabs.height
                    width: changes ? Math.max(implicitWidth,
                        Math.ceil(changesLabel.advanceWidth) + leftPadding + rightPadding) : implicitWidth
                    leftPadding: bar.pane.small ? Skin.space.xs : Skin.space.compact
                    alignLeft: changes
                    text: bar.pane.fmt.tabs[rowData] + (changes && count ? "  " + count : "")
                    flatStyle: true
                    hoverColor: "transparent"
                    tabStyle: true
                    selected: bar.feed.tab === rowData
                    symbol: rowData === "arbiter" ? "scales" : ""
                    font.pixelSize: bar.pane.small ? Skin.text.body : Skin.text.label
                    onClicked: bar.feed.show(rowData)
                    onSelectedChanged: Qt.callLater(reveal)
                    Component.onCompleted: Qt.callLater(reveal)

                    function reveal() {
                        if (selected) {
                            holder.contentX = Math.max(0, Math.min(x, holder.contentWidth - holder.width))
                        }
                    }
                }
            }
        }
    }
    DeskButton {
        objectName: "pipeline-tab-runners"
        visible: bar.feed.available.includes("runners")
        Layout.rightMargin: bar.pane.readingInset - Skin.space.md
        Layout.preferredHeight: Skin.sizes.shortRow
        symbol: "options"
        text: bar.pane.small ? "" : bar.labels.pipeRunners
        description: bar.labels.pipeRunnerTab
        selected: bar.feed.tab === "runners"
        tabStyle: true
        flatStyle: true
        hoverColor: "transparent"
        font.pixelSize: bar.pane.small ? Skin.text.body : Skin.text.label
        onClicked: bar.feed.show("runners")
    }
}
