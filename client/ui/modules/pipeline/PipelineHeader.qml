pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

GridLayout {
    id: bar

    required property var panel
    readonly property var labels: panel.labels
    readonly property var view: panel.view
    readonly property var dialog: projects.popup
    readonly property bool wrap: panel.width < Skin.limits.pipelineHeader
    readonly property bool phone: panel.width < Skin.limits.phone
    readonly property int inset: phone ? Skin.space.lg : Skin.space.xxl
    columns: 4
    columnSpacing: phone ? Skin.space.md : Skin.space.lg
    rowSpacing: 0

    RowLayout {
        Layout.row: 0
        Layout.column: 0
        Layout.leftMargin: bar.inset
        Layout.fillWidth: bar.wrap
        Layout.minimumWidth: 0
        Layout.preferredHeight: Skin.sizes.heading
        spacing: Skin.space.md
        Glyph {
            visible: bar.panel.width >= Skin.limits.narrowBar
            name: "pipeline"
            size: Skin.sizes.iconTitle
            ink: Skin.colors.accent
        }
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: bar.labels.pipeline
            font.pixelSize: bar.phone ? Skin.text.title : Skin.text.pageTitle
            font.weight: Skin.text.strong
        }
        Separator {
            Layout.leftMargin: Skin.space.xs
            vertical: true
            visible: !bar.wrap
        }
    }

    Flickable {
        id: strip
        Layout.row: bar.wrap ? 1 : 0
        Layout.column: bar.wrap ? 0 : 1
        Layout.columnSpan: bar.wrap ? 4 : 1
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        Layout.bottomMargin: bar.wrap ? Skin.space.md : 0
        Layout.leftMargin: bar.wrap ? bar.inset : Skin.space.xxl
        Layout.rightMargin: bar.wrap ? bar.inset : 0
        Layout.preferredHeight: Skin.sizes.button
        contentWidth: filters.implicitWidth
        contentHeight: height
        boundsBehavior: Flickable.StopAtBounds
        flickableDirection: Flickable.HorizontalFlick
        clip: true
        ScrollBar.horizontal: StripBar {}

        Row {
            id: filters
            spacing: bar.phone ? Skin.space.micro : Skin.space.md

            Repeater {
                model: ["all"].concat(bar.view.groups)
                AbstractButton {
                    id: filter
                    required property string modelData
                    readonly property bool selected: bar.view.group === modelData
                    objectName: "pipeline-filter-" + modelData
                    Accessible.name: bar.panel.style.names[modelData] + " " + total.text
                    Accessible.checked: selected
                    implicitHeight: Skin.sizes.button
                    implicitWidth: contentItem.implicitWidth + leftPadding + rightPadding
                    leftPadding: bar.phone ? Skin.space.md : Skin.space.lg
                    rightPadding: leftPadding
                    background: ActionSurface {
                        control: filter
                        selected: filter.selected
                    }
                    contentItem: RowLayout {
                        spacing: Skin.space.sm
                        Rectangle {
                            visible: filter.modelData !== "all"
                            implicitWidth: Skin.sizes.dot
                            implicitHeight: width
                            radius: width / 2
                            color: bar.panel.style.tone(filter.modelData)
                        }
                        Caption {
                            text: bar.panel.style.names[filter.modelData]
                            font.pixelSize: bar.phone ? Skin.text.caption : Skin.text.body
                            font.weight: filter.selected ? Skin.text.strong : Skin.text.regular
                            color: filter.selected ? Skin.colors.accent : Skin.colors.soft
                        }
                        Caption {
                            id: total
                            text: bar.view.count(filter.modelData)
                            font.pixelSize: Skin.text.caption
                            font.weight: Skin.text.strong
                            color: filter.selected ? Skin.colors.accent : Skin.colors.muted
                        }
                    }
                    onClicked: {
                        bar.view.group = modelData
                        strip.contentX = Math.max(0, Math.min(x, strip.contentWidth - strip.width))
                    }
                }
            }
        }
    }

    Choice {
        id: projects
        objectName: "pipeline-project"
        Layout.row: 0
        Layout.column: 2
        Layout.preferredWidth: bar.phone ? Math.min(Skin.sizes.narrowField, bar.panel.width * 0.41)
            : Skin.sizes.pipelineCell
        Layout.minimumWidth: 0
        label: bar.labels.project
        value: bar.view.project
        items: bar.view.projects
        onPicked: id => bar.view.project = id
    }
    DeskButton {
        objectName: "pipeline-refresh"
        Layout.row: 0
        Layout.column: 3
        Layout.rightMargin: bar.phone ? Skin.space.md : Skin.space.lg
        symbol: "refresh"
        flatStyle: true
        description: bar.labels.reload
        enabled: !bar.panel.feed.writer.running
        onClicked: bar.panel.feed.refresh(true)
    }
}
