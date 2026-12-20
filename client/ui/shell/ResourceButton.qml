pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import "../components"
import "../services"
import "../state"
import "../theme"

AbstractButton {
    id: button

    required property ResourceMonitor monitor
    required property var labels
    required property bool expanded

    readonly property bool compact: width < Skin.sizes.resourceButton
    readonly property bool high: monitor.cpuHigh || monitor.ramHigh
    readonly property var sample: monitor.stale ? null : monitor.sample
    readonly property string cpu: Format.percent(sample?.cpu)
    readonly property string ram: Format.percent(sample?.ramPercent)

    objectName: "resources"
    implicitHeight: Skin.sizes.button
    implicitWidth: Skin.sizes.resourceButton
    hoverEnabled: true

    Accessible.name: labels.resources + " · " + (sample
        ? labels.resourceUsage.replace("{cpu}", cpu).replace("{ram}", ram)
        : monitor.failure ? labels.resourceUnavailable : labels.loading)
    ToolTip.text: Accessible.name
    ToolTip.visible: hovered && !expanded
    ToolTip.delay: Skin.motion.hint

    background: ActionSurface {
        control: button
        selected: button.expanded
    }

    contentItem: Item {
        Glyph {
            objectName: "resourcePulse"
            anchors.centerIn: parent
            visible: button.compact
            name: "pulse"
            ink: button.high ? Skin.colors.pending : button.expanded || button.hovered
                ? Skin.colors.accent : Skin.colors.muted
        }

        Column {
            anchors.centerIn: parent
            visible: !button.compact
            width: parent.width - Skin.space.inlineGap * 2
            spacing: Skin.space.hairline

            Repeater {
                model: [button.labels.resourceCPU, button.labels.resourceRAM]

                delegate: Item {
                    id: metric
                    required property int index
                    required property string modelData

                    readonly property bool memory: index === 1
                    readonly property bool high: memory ? button.monitor.ramHigh : button.monitor.cpuHigh
                    readonly property var load: memory ? button.sample?.ramPercent : button.sample?.cpu

                    width: parent.width
                    height: Skin.text.body

                    Caption {
                        anchors.verticalCenter: parent.verticalCenter
                        font.pixelSize: Skin.text.meta
                        font.weight: Skin.text.medium
                        color: metric.high ? Skin.colors.pending : Skin.colors.muted
                        text: metric.modelData
                    }

                    ProgressTrack {
                        anchors.verticalCenter: parent.verticalCenter
                        x: Skin.space.gutter - Skin.space.hairline
                        width: Skin.sizes.resourceTrack
                        height: Skin.space.xs
                        radius: height / 2
                        value: Number.isFinite(metric.load) ? metric.load / 100 : 0
                        color: Qt.tint(Skin.colors.rail, Qt.alpha(Skin.colors.soft, 0.2))
                        fill: metric.high ? Skin.colors.pending
                            : Qt.tint(Skin.colors.rail, Qt.alpha(Skin.colors.accent, 0.88))
                        Accessible.ignored: true
                    }

                    Caption {
                        objectName: metric.memory ? "resourceRam" : "resourceCpu"
                        anchors.verticalCenter: parent.verticalCenter
                        anchors.right: parent.right
                        font.pixelSize: Skin.text.meta
                        font.weight: Skin.text.strong
                        font.features: ({ "tnum": 1 })
                        color: metric.high ? Skin.colors.pending : Skin.colors.soft
                        text: metric.memory ? button.ram : button.cpu
                    }
                }
            }
        }
    }
}
