pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../components"
import "../services"
import "../theme"

Row {
    id: strip
    objectName: "pipelineCounters"

    required property var counts
    required property var labels
    required property string group
    required property real room

    signal openRequested(string group)

    readonly property var groups: ["running", "waiting", "stopped", "finished"]
    readonly property real rowWidth: groups.reduce((sum, name) => sum + buttonWidth(name, false),
        Skin.sizes.button)
    readonly property real stackedWidth: groups.reduce((sum, name) => sum + buttonWidth(name, true), 0)
    readonly property bool stacked: room < rowWidth
    readonly property bool iconOnly: room < stackedWidth
    readonly property string summary: labels.pipeline + "\n" + (counts
        ? groups.map(name => description(name)).join("\n") : labels.pipeNoInfo)
    visible: room >= Skin.sizes.button

    RunStatus {
        id: status
        labels: strip.labels
    }

    FontMetrics {
        id: metrics
        font.family: Skin.text.family
        font.pixelSize: Skin.text.caption
        font.weight: Skin.text.strong
    }

    function number(name) {
        return String(counts?.[name] ?? "—")
    }

    function description(name) {
        return status.names[name] + " · " + (counts ? number(name) : labels.pipeNoInfo)
    }

    // В строке значок и число занимают одну кнопку. Под длинные числа
    // расширяем только их кнопку, подпись группы всегда остаётся в подсказке.
    function buttonWidth(name, column) {
        const minimum = column && !Skin.touch ? Skin.space.section : Skin.sizes.button
        const icon = column ? 0 : Skin.sizes.iconSmall + Skin.space.micro
        const value = Math.ceil(metrics.advanceWidth(number(name)))

        return Math.max(minimum, icon + value + 2 * Skin.space.xs)
    }

    DeskButton {
        objectName: "pipeline-open"
        visible: strip.iconOnly || strip.room >= strip.stackedWidth + Skin.sizes.button
        flatStyle: true
        symbol: "pipeline"
        description: strip.summary
        selected: strip.group === "all" || strip.iconOnly && !!strip.group
        Accessible.selected: selected
        onClicked: strip.openRequested("all")
    }

    Repeater {
        model: strip.groups
        delegate: DeskButton {
            id: counter
            required property string modelData
            objectName: "pipeline-count-" + modelData
            readonly property string value: strip.number(modelData)
            readonly property color tone: status.tone(modelData)
            visible: !strip.iconOnly
            implicitWidth: strip.buttonWidth(modelData, strip.stacked)
            selected: strip.group === modelData
            flatStyle: true
            description: strip.labels.pipeline + " · " + strip.description(modelData)
            Accessible.selected: selected
            onClicked: strip.openRequested(modelData)

            contentItem: Item {
                GridLayout {
                    anchors.centerIn: parent
                    columns: strip.stacked ? 1 : 2
                    columnSpacing: Skin.space.micro
                    rowSpacing: 0
                    Glyph {
                        Layout.alignment: Qt.AlignCenter
                        name: status.icon(counter.modelData)
                        ink: counter.tone
                        size: strip.stacked ? Skin.sizes.iconDetail : Skin.sizes.iconSmall
                    }
                    Caption {
                        Layout.alignment: Qt.AlignCenter
                        text: counter.value
                        font: metrics.font
                        color: counter.tone
                    }
                }
            }
        }
    }
}
