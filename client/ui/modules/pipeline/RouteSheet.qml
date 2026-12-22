pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Sheet {
    id: sheet
    required property var panel
    required property var pane
    readonly property var labels: panel.labels
    readonly property var feed: panel.feed
    readonly property var fmt: panel.style
    readonly property bool listOnly: availableWidth < Skin.limits.pipelineResult
    readonly property var nodes: feed.card?.nodes || []
    readonly property int rows: new Set(nodes.map(item => item.point[1])).size
    targetWidth: Skin.sizes.pipelineSheet
    targetHeight: Math.min(Skin.sizes.pipelineMap, 2 * padding + Skin.sizes.button
        + 2 * Skin.space.md + Skin.sizes.border + Math.max(nodes.length * Skin.sizes.row,
            listOnly ? 0 : rows * Skin.sizes.pipelineStrip))

    onOpened: {
        const index = feed.card?.nodes.findIndex(item => item.id === feed.node?.id) ?? -1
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
                    height: Skin.sizes.row
                    leftPadding: Skin.space.md
                    rightPadding: leftPadding
                    Accessible.name: modelData.label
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
                            spacing: Skin.space.tiny
                            Caption {
                                Layout.fillWidth: true
                                Layout.minimumWidth: 0
                                text: stage.modelData.label
                                font.weight: stage.current ? Skin.text.strong : Skin.text.medium
                            }
                            Caption {
                                Layout.fillWidth: true
                                Layout.minimumWidth: 0
                                font.pixelSize: Skin.text.caption
                                color: Skin.colors.muted
                                text: [sheet.fmt.statuses[stage.modelData.status] || stage.modelData.status,
                                    sheet.fmt.executor(stage.modelData)].filter(Boolean).join(" · ")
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
                    panel: sheet.panel
                    pane: sheet.pane
                    expanded: true
                    onPicked: sheet.close()
                }
            }
        }
    }
}
