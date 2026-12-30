pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../components/route"
import "../../services"
import "../../theme"

Sheet {
    id: sheet
    required property var panel
    required property var pane
    readonly property var labels: panel.labels
    readonly property var feed: panel.feed
    readonly property var fmt: panel.style
    readonly property bool listOnly: availableWidth < Skin.limits.pipelineResult
    readonly property var nodes: pane?.route.nodes || []
    readonly property int rows: new Set(nodes.map(item => item.point[1])).size
    targetWidth: Skin.sizes.pipelineSheet
    targetHeight: Math.min(Skin.sizes.pipelineMap, 2 * padding + Skin.sizes.button
        + 2 * Skin.space.md + Skin.sizes.border + Math.max(nodes.length * Skin.sizes.pipelineRow,
            listOnly ? 0 : rows * Skin.sizes.pipelineStrip))

    onOpened: {
        const index = nodes.findIndex(item => item.id === feed.node?.id)
        if (index >= 0) {
            stages.positionViewAtIndex(index, ListView.Contain)
        }
    }
    contentItem: ColumnLayout {
        spacing: Skin.space.md
        RowLayout {
            Layout.fillWidth: true
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: sheet.labels.pipeStages + "  ·  #" + (sheet.feed.owner?.id || "")
                font.pixelSize: Skin.text.panelTitle
                font.weight: Skin.text.strong
            }
            DeskButton {
                objectName: "pipeline-returns"
                visible: !sheet.listOnly && !!sheet.feed.card?.edges.some(edge => edge.back)
                symbol: "history"
                text: sheet.labels.pipeReturns
                selected: !!sheet.pane?.returns
                flatStyle: true
                onClicked: sheet.pane.returns = !sheet.pane.returns
            }
            DeskButton {
                objectName: "pipeline-map-close"
                symbol: "close"
                description: sheet.labels.close
                flatStyle: true
                onClicked: sheet.close()
            }
        }
        Separator {
            Layout.fillWidth: true
        }
        RowLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 0
            spacing: Skin.space.lg
            ListView {
                id: stages
                objectName: "pipeline-stage-list"
                Layout.fillWidth: sheet.listOnly
                Layout.preferredWidth: Skin.sizes.taskColumn
                Layout.fillHeight: true
                clip: true
                model: sheet.visible ? sheet.nodes : []
                ScrollBar.vertical: ScrollBar {}
                delegate: AbstractButton {
                    id: stage
                    required property var modelData
                    readonly property bool current: sheet.feed.node?.id === modelData.id
                    objectName: "pipeline-pick-" + modelData.id
                    width: stages.width
                    height: Math.max(Skin.sizes.pipelineRow, contentItem.implicitHeight + Skin.space.md)
                    leftPadding: Skin.space.md
                    rightPadding: leftPadding
                    Accessible.name: [modelData.label, state.text, executor.description].join(" · ")
                    ToolTip.visible: hovered || visualFocus
                    ToolTip.delay: Skin.motion.hint
                    ToolTip.text: Format.tooltip(Accessible.name)
                    Accessible.checked: current
                    background: ActionSurface {
                        control: stage
                        selected: stage.current
                    }
                    contentItem: RowLayout {
                        spacing: Skin.space.lg
                        Glyph {
                            name: sheet.fmt.symbol(stage.modelData)
                            ink: sheet.fmt.stepTone(stage.modelData.status)
                        }
                        ColumnLayout {
                            Layout.fillWidth: true
                            Layout.minimumWidth: 0
                            spacing: Skin.space.tiny
                            Caption {
                                Layout.fillWidth: true
                                Layout.minimumWidth: 0
                                text: stage.modelData.label
                                wrapMode: Text.Wrap
                                elide: Text.ElideNone
                                font.weight: stage.current ? Skin.text.strong : Skin.text.medium
                            }
                            Caption {
                                Layout.fillWidth: true
                                Layout.minimumWidth: 0
                                id: state
                                font.pixelSize: Skin.text.caption
                                color: sheet.fmt.stepTone(stage.modelData.status)
                                text: sheet.fmt.statuses[stage.modelData.status] || stage.modelData.status
                            }
                            StageRunner {
                                id: executor
                                Layout.alignment: Qt.AlignLeft
                                Layout.maximumWidth: parent.width
                                Layout.fillWidth: false
                                Layout.minimumWidth: 0
                                multiline: true
                                prefix: stage.objectName
                                stage: stage.modelData
                                fmt: sheet.fmt
                            }
                        }
                    }
                    onClicked: {
                        sheet.feed.choose(modelData.id)
                        sheet.close()
                    }
                }
            }
            Separator {
                visible: !sheet.listOnly
                vertical: true
                Layout.fillHeight: true
            }
            Loader {
                active: sheet.visible && !sheet.listOnly && !!sheet.pane
                visible: active
                Layout.fillWidth: true
                Layout.fillHeight: true
                Layout.minimumWidth: 0
                sourceComponent: RouteDiagram {
                    readonly property var route: sheet.pane?.route
                    card: route?.card || null
                    live: route?.live || false
                    style: sheet.fmt
                    focusID: route?.focusID || ""
                    prefix: "pipeline-map-"
                    expanded: true
                    returns: !!sheet.pane?.returns
                    preview: route?.preview || null
                    onPicked: nodeId => {
                        sheet.feed.choose(nodeId)
                        sheet.close()
                    }
                }
            }
        }
    }
}
