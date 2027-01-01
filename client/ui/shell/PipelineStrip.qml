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
    readonly property real reservedWidth: groups.reduce((sum, name) => sum + buttonWidth(name, false, true),
        Skin.sizes.button)
    readonly property real stackedWidth: groups.reduce((sum, name) => sum + buttonWidth(name, true), 0)
    readonly property bool stacked: room < reservedWidth
    readonly property bool iconOnly: room < stackedWidth
    readonly property string summary: labels.pipeline + "\n" + (counts
        ? groups.map(name => description(name)).join("\n") : labels.pipeNoInfo)
    visible: room >= Skin.sizes.button

    RunStatus {
        id: status
        labels: strip.labels
    }

    TextMetrics {
        id: reserve
        font.family: Skin.text.family
        font.pixelSize: Skin.text.caption
        font.weight: Skin.text.strong
        font.features: ({ "tnum": 1 })
        text: "888"
    }
    FontMetrics {
        id: metrics
        font: reserve.font
    }

    function number(name) {
        return String(counts?.[name] ?? "—")
    }

    function description(name) {
        return status.names[name] + " · " + (counts ? number(name) : labels.pipeNoInfo)
    }

    // Запас на три цифры нужен при выборе раскладки. В самой строке соседние
    // кнопки делят пополам тот же промежуток, что и значки исполнителей.
    function buttonWidth(name, column, reserveDigits = false) {
        const minimum = Skin.touch ? Skin.sizes.button : Skin.sizes.iconDetail + Skin.space.row
        const value = metrics.advanceWidth(number(name))
        const digits = Math.ceil(column || reserveDigits ? Math.max(reserve.advanceWidth, value) : value)
        const space = column ? Skin.space.tiny : Skin.sizes.iconSmall + Skin.space.micro + Skin.space.row

        return Math.max(minimum, digits + space)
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
                    objectName: "pipelinePair"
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
