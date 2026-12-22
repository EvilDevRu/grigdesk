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
    spacing: Skin.space.md

    Flickable {
        id: holder
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        Layout.leftMargin: bar.pane.inset - Skin.space.md
        Layout.preferredHeight: Skin.sizes.shortRow
        contentWidth: tabs.width
        contentHeight: height
        boundsBehavior: Flickable.StopAtBounds
        flickableDirection: Flickable.HorizontalFlick
        clip: true
        ScrollBar.horizontal: StripBar {}
        Row {
            id: tabs
            height: parent.height
            spacing: bar.pane.small ? Skin.space.xs : Skin.space.lg
            Repeater {
                model: bar.feed.available
                DeskButton {
                    id: tab
                    required property string modelData
                    readonly property int count: bar.feed.diff?.files.length || 0
                    objectName: "pipeline-tab-" + modelData
                    height: tabs.height
                    text: bar.pane.fmt.tabs[modelData]
                        + (modelData === "changes" && count ? "  " + count : "")
                    flatStyle: true
                    tabStyle: true
                    selected: bar.feed.tab === modelData
                    symbol: modelData === "arbiter" ? "spark" : ""
                    font.pixelSize: bar.pane.small ? Skin.text.body : Skin.text.label
                    onClicked: bar.feed.show(modelData)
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
        objectName: "pipeline-stand"
        visible: !!bar.pane.card?.stand
        Layout.rightMargin: bar.pane.inset
        symbol: "detach"
        text: bar.pane.width > Skin.limits.pipelineResult ? bar.labels.pipeStand : ""
        description: bar.labels.pipeStand + " · " + (bar.pane.card?.stand || "")
        flatStyle: true
        onClicked: bar.pane.openStand()
    }
}
