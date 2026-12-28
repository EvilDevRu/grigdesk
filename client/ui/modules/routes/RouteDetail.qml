pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../components/route"
import "../../theme"

Item {
    id: detail
    required property var panel
    readonly property var feed: panel.feed
    readonly property var view: panel.view
    readonly property var labels: panel.labels
    readonly property bool narrow: width < Skin.limits.boardTable
    readonly property bool shortView: height < Skin.limits.pipelineResult
    readonly property bool lines: narrow || view.lines || height < Skin.limits.pipelineShort
    readonly property int inset: narrow ? Skin.space.xl : Skin.space.section
    readonly property var options: feed.options
    readonly property bool proposed: options?.routeSuggestion?.route === view.route
    readonly property bool selected: !!feed.task && !proposed && view.route !== options?.defaultRoute
    readonly property string summary: feed.problem || (feed.preview && proposed
        ? options.routeSuggestion?.reason : "") || view.overview

    ColumnLayout {
        anchors.fill: parent
        anchors.leftMargin: detail.feed.task
            ? Math.max(detail.inset, (detail.width - Skin.sizes.routesPreview) / 2) : detail.inset
        anchors.rightMargin: anchors.leftMargin
        spacing: 0

        RowLayout {
            Layout.fillWidth: true
            Layout.topMargin: detail.narrow || detail.shortView ? Skin.space.md : Skin.space.xl
            spacing: Skin.space.md
            Caption {
                objectName: "route-title"
                Layout.minimumWidth: 0
                text: detail.view.row?.title || detail.view.route || detail.labels.routeProjectCatalog
                font.pixelSize: detail.narrow ? Skin.text.panelTitle : Skin.text.resourceValue
                font.weight: Skin.text.bold
            }
            Badge {
                objectName: "route-badge"
                visible: !detail.narrow || !detail.feed.preview
                labelText: detail.feed.editing ? detail.labels.routeDraft
                    : detail.proposed ? detail.labels.routeSuggested
                    : detail.selected ? detail.labels.routeChosen
                    : detail.feed.preview ? detail.labels.routeDefault : detail.labels.routePublished
                tone: detail.feed.editing ? Skin.colors.pending
                    : detail.feed.preview ? Skin.colors.accent : Skin.colors.ok
            }
            Item {
                Layout.fillWidth: true
            }
            Choice {
                objectName: "route-alternative"
                visible: detail.feed.preview
                Layout.preferredWidth: detail.narrow ? Skin.sizes.narrowField : Skin.sizes.choiceWidth
                label: detail.labels.pipeRoute
                items: detail.view.rows.filter(row => detail.options?.routes?.includes(row.id))
                    .map(row => ({id: row.id, label: row.title || row.id}))
                value: detail.view.route
                onPicked: id => detail.panel.choose(id)
            }
            Caption {
                visible: !detail.narrow && !!detail.feed.book?.review
                text: detail.labels.routeChecked
                color: Skin.colors.ok
            }
            Glyph {
                visible: !!detail.feed.book?.review
                name: "check"
                ink: Skin.colors.ok
            }
        }
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.topMargin: Skin.space.xs
            Layout.bottomMargin: Skin.space.md
            visible: detail.height >= Skin.limits.pipelineTiny
            text: detail.summary
            maximumLineCount: 2
            lineHeight: Skin.text.reading
            wrapMode: Text.Wrap
            color: detail.feed.problem ? Skin.colors.warn : Skin.colors.soft
        }
        RowLayout {
            visible: !detail.narrow && detail.height >= Skin.limits.pipelineShort
            Layout.fillWidth: true
            spacing: Skin.space.lg
            Repeater {
                model: [detail.labels.routeChart, detail.labels.boardList]
                DeskButton {
                    required property int index
                    required property string modelData
                    objectName: index ? "route-list" : "route-chart"
                    symbol: index ? "logs" : "pipeline"
                    text: modelData
                    flatStyle: true
                    tabStyle: true
                    implicitHeight: Skin.sizes.listTabs + Skin.space.md
                    leftPadding: 0
                    selected: !!index === detail.view.lines
                    onClicked: detail.view.lines = !!index
                }
            }
            Separator { vertical: true }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: detail.view.count(detail.view.row)
                font.pixelSize: Skin.text.caption
                color: Skin.colors.muted
            }
            DeskButton {
                objectName: "route-returns"
                visible: !detail.lines && detail.view.hasReturns
                symbol: "undo"
                text: detail.labels.pipeReturns
                description: detail.labels.routeAllReturns
                selected: detail.view.returns
                flatStyle: !selected
                onClicked: detail.view.returns = !selected
            }
        }
        Separator { Layout.fillWidth: true }
        Loader {
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 0
            Layout.minimumWidth: 0
            sourceComponent: !detail.view.nodes.length ? empty : detail.lines ? list : chart
        }
        Separator { Layout.fillWidth: true }
        StageSummary {
            visible: !!detail.view.node && detail.height > Skin.limits.pipelineTiny
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            panel: detail.panel
            compact: detail.shortView
        }
        RouteActions {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.topMargin: Skin.space.md
            Layout.bottomMargin: detail.shortView ? Skin.space.sm : Skin.space.xl
            panel: detail.panel
            compact: detail.shortView || detail.narrow
        }
    }
    Component {
        id: empty
        StateMessage {
            labels: detail.labels
            busy: detail.feed.busy
            emptyText: detail.labels.routeEmptySteps
        }
    }
    Component {
        id: list
        StageList {
            panel: detail.panel
        }
    }
    Component {
        id: chart
        RouteDiagram {
            objectName: "route-diagram"
            style: detail.view
            card: detail.view.graph
            focusID: detail.view.node?.id || ""
            prefix: "route-stage-"
            expanded: true
            plan: true
            tight: height < Skin.sizes.pipelineStrip * 2
            onPicked: nodeId => detail.view.choose(nodeId)
        }
    }
}
