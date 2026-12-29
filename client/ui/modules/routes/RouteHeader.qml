pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Item {
    id: bar
    required property var panel
    readonly property var feed: panel.feed
    readonly property var labels: panel.labels
    readonly property bool compact: width < Skin.limits.pipelineResult
    readonly property bool phone: width < Skin.limits.phone
    readonly property bool tiny: width < Skin.limits.pipelineTiny
    readonly property bool editable: !!feed.book && (!feed.task || feed.preview)
    implicitHeight: Skin.sizes.heading

    RowLayout {
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.leftMargin: bar.panel.back ? Skin.space.md : Skin.space.pageInset
        anchors.rightMargin: bar.panel.host.frameInset + Skin.space.md
        height: Skin.sizes.headingRow
        spacing: bar.compact ? Skin.space.micro : Skin.space.md
        DeskButton {
            objectName: "section-back"
            visible: bar.panel.back
            symbol: "back"
            description: bar.labels.panelBack
            flatStyle: true
            onClicked: bar.panel.goBack()
        }
        PanelTitle {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            symbol: bar.phone || bar.panel.back ? "" : "routes"
            title: bar.feed.task ? "#" + bar.feed.task.id + "  ·  " + bar.feed.task.title : bar.labels.routes
            compact: bar.phone
        }
        DeskButton {
            objectName: "route-new"
            visible: bar.editable && !bar.panel.screen && !bar.feed.editing
                && (!bar.phone || !bar.panel.detail || bar.feed.preview)
            enabled: !bar.feed.busy && !bar.panel.session.agent.running
            symbol: "plus"
            text: bar.compact ? "" : bar.labels.routeNew
            description: bar.labels.routeNew
            flatStyle: true
            onClicked: bar.panel.edit(true)
        }
        Separator {
            visible: !bar.compact && !bar.feed.task && bar.editable
            vertical: true
            Layout.rightMargin: Skin.space.sm
        }
        Choice {
            objectName: "route-project"
            label: bar.labels.project
            visible: items.length > 0 && (!bar.panel.screen
                || bar.panel.screen === "setup" && bar.feed.direct)
            Layout.preferredWidth: bar.phone ? Math.min(bar.width / 3, Skin.sizes.narrowField)
                : Skin.sizes.choiceWidth
            Layout.minimumWidth: 0
            items: bar.feed.projects
            value: bar.feed.profile
            enabled: !bar.panel.session.running
            onPicked: id => bar.panel.project(id)
        }
        DeskButton {
            objectName: "section-refresh"
            symbol: "refresh"
            flatStyle: true
            description: bar.labels.reload
            enabled: !bar.feed.busy
            visible: !bar.panel.screen && (!bar.phone || bar.feed.stale || !!bar.feed.error)
            onClicked: {
                if (!bar.feed.projects.length) {
                    bar.feed.catalog.refreshWorkspace()
                } else {
                    bar.feed.reload()
                }
            }
        }
        PanelActions {
            host: bar.panel.host
        }
    }
    Separator {
        width: parent.width
        anchors.bottom: parent.bottom
    }
}
