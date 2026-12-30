import QtQuick
import QtQuick.Controls.Basic
import "../../theme"

Flickable {
    id: scroll
    required property var pane
    readonly property var panel: pane.panel
    readonly property var feed: pane.feed
    readonly property var labels: pane.labels
    readonly property var fmt: pane.fmt
    property real inset: pane.headingInset
    property real verticalInset: pane.inset
    property real contentSpacing: Skin.space.lg
    readonly property string stage: feed.node?.id || ""
    default property alias contents: body.data

    clip: true
    boundsBehavior: Flickable.StopAtBounds
    flickableDirection: Flickable.VerticalFlick
    contentHeight: body.implicitHeight + 2 * verticalInset
    contentWidth: width
    ScrollBar.vertical: ScrollBar {}
    onStageChanged: contentY = 0

    Column {
        id: body
        width: Math.max(0, scroll.width - 2 * scroll.inset)
        x: scroll.inset
        y: scroll.verticalInset
        spacing: scroll.contentSpacing
    }
}
