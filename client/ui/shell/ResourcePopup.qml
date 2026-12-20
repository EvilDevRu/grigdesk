pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../components"
import "../services"
import "../state"
import "../theme"

Popup {
    id: popup

    required property Item trigger
    required property real anchorX
    required property ResourceMonitor monitor
    required property var labels
    required property string language

    readonly property var sample: monitor.sample
    readonly property real edge: Skin.space.md * scale
    readonly property string period: !sample ? monitor.failure ? labels.resourceUnavailable : labels.loading
        : monitor.stale ? labels.resourceStale.replace("{time}", Format.time(monitor.lastTime))
        : monitor.port ? labels.resourceMinute : labels.demo

    objectName: "resourcePopup"
    parent: Overlay.overlay
    modal: true
    focus: true
    scale: Skin.zoom
    transformOrigin: Popup.TopLeft
    padding: Skin.space.xl
    topPadding: 0
    bottomPadding: Skin.space.lg
    width: Math.min(Skin.sizes.resourcePanel, (parent.width - edge * 2) / scale)
    x: Math.round(Math.max(edge, Math.min(anchorX - width * scale / 2, parent.width - width * scale - edge)))
    y: Math.round((Skin.sizes.bar + Skin.space.sm) * scale)
    closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutside

    background: PopupSurface {
        radius: Skin.radius.dialog
        border.color: Qt.tint(Skin.colors.side, Qt.alpha(Skin.colors.muted, 0.29))
    }
    Overlay.modal: Item {
        Rectangle {
            y: popup.y - Skin.space.tool * popup.scale
            width: parent.width
            height: parent.height - y
            color: Skin.colors.menuShade
        }
    }

    onClosed: {
        if (trigger.visible) {
            trigger.forceActiveFocus()
        }
    }

    function number(value) {
        const rounded = Math.round(value * 10) / 10
        const precision = Number.isInteger(rounded) ? 0 : 1
        return rounded.toLocaleString(Qt.locale(language), "f", precision)
    }

    function size(value) {
        return Number.isFinite(value) ? labels.resourceSize.replace("{value}", number(value)) : "—"
    }

    function usage(used, total) {
        return Number.isFinite(used) && Number.isFinite(total)
            ? labels.resourceUsed.replace("{used}", number(used)).replace("{total}", number(total)) : "—"
    }

    /**
     * В русском языке для 11–14 потоков форма отличается от 1–4.
     * В английском единственное число применяется только к одному потоку.
     */
    function threads(count) {
        const last = count % 10
        const teen = count % 100 >= 11 && count % 100 <= 14
        const one = language === "ru" ? last === 1 && !teen : count === 1
        const few = language === "ru" && last >= 2 && last <= 4 && !teen
        const label = one ? labels.resourceThread : few ? labels.resourceThreadsFew : labels.resourceThreads
        return label.replace("{count}", count)
    }

    /**
     * Датчик и число логических процессоров приходят независимо.
     * Пустые показания не создают ни нулевую температуру, ни лишний разделитель.
     */
    function processorInfo() {
        const parts = []
        if (sample?.threads) {
            parts.push(threads(sample.threads))
        }
        if (Number.isFinite(sample?.temperature)) {
            parts.push(labels.resourceTemperature.replace("{value}", number(sample.temperature)))
        }
        return parts.join(" · ") || "—"
    }

    component Reading: ColumnLayout {
        id: reading

        required property bool memory
        readonly property bool high: memory ? popup.monitor.ramHigh : popup.monitor.cpuHigh
        readonly property var value: memory ? popup.sample?.ramPercent : popup.sample?.cpu

        Layout.fillWidth: true
        Layout.preferredWidth: 1
        spacing: Skin.space.xs

        Caption {
            Layout.fillWidth: true
            color: Skin.colors.soft
            font.weight: Skin.text.medium
            text: reading.memory ? popup.labels.resourceMemory : popup.labels.resourceProcessor
        }
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.row

            Caption {
                objectName: reading.memory ? "detailRam" : "detailCpu"
                text: Format.percent(reading.value)
                font.pixelSize: popup.width < Skin.sizes.resourcePanel
                    ? Skin.text.dialogTitle : Skin.text.resourceValue
                font.weight: Skin.text.strong
                font.features: ({ "tnum": 1 })
                color: reading.high ? Skin.colors.pending : Skin.colors.ink
            }
            ResourceTrend {
                Layout.fillWidth: true
                monitor: popup.monitor
                field: reading.memory ? "ram" : "cpu"
                ink: popup.monitor.stale ? Skin.colors.muted
                    : reading.high ? Skin.colors.pending : Skin.colors.accent
            }
        }
        Caption {
            objectName: reading.memory ? "detailMemory" : "detailProcessor"
            Layout.fillWidth: true
            font.pixelSize: Skin.text.caption
            fontSizeMode: Text.HorizontalFit
            minimumPixelSize: Skin.text.overline
            color: Skin.colors.muted
            text: reading.memory ? popup.usage(popup.sample?.ramUsedGb, popup.sample?.ramTotalGb)
                : popup.processorInfo()
        }
    }

    component Detail: RowLayout {
        id: detail

        required property string label
        required property string reading
        property bool high: false

        Layout.fillWidth: true
        Layout.preferredHeight: Skin.space.section + Skin.space.tiny
        spacing: Skin.space.md

        Caption {
            Layout.fillWidth: true
            color: Skin.colors.muted
            text: detail.label
            ToolTip.visible: truncated && hint.hovered
            ToolTip.text: Format.tooltip(text)
            ToolTip.delay: Skin.motion.hint
            HoverHandler {
                id: hint
            }
        }
        Caption {
            text: detail.reading
            font.weight: Skin.text.medium
            color: detail.high ? Skin.colors.pending : Skin.colors.ink
        }
    }

    contentItem: ColumnLayout {
        objectName: "resourceContent"
        spacing: 0

        RowLayout {
            Layout.fillWidth: true
            Layout.rightMargin: -Skin.space.row
            Layout.preferredHeight: Skin.sizes.button + Skin.space.lg
            spacing: Skin.space.sm

            Caption {
                Layout.fillWidth: true
                text: popup.labels.resources
                font.pixelSize: Skin.text.title
                font.weight: Skin.text.strong
            }
            Caption {
                objectName: "resourcePeriod"
                text: popup.period
                color: popup.monitor.failure ? Skin.colors.pending : Skin.colors.muted
                font.pixelSize: Skin.text.caption
            }
            DeskButton {
                objectName: "closeResources"
                flatStyle: true
                description: popup.labels.close
                symbol: "close"
                onClicked: popup.close()
            }
        }

        RowLayout {
            Layout.fillWidth: true
            Layout.topMargin: Skin.space.sm
            Layout.bottomMargin: Skin.space.xl
            spacing: Skin.space.panel

            Reading {
                memory: false
            }
            Separator {
                Layout.fillHeight: true
                Layout.topMargin: Skin.space.xs
                Layout.bottomMargin: Skin.space.xs
                vertical: true
            }
            Reading {
                memory: true
            }
        }

        Separator {
            Layout.fillWidth: true
            Layout.bottomMargin: Skin.space.row
        }
        Detail {
            objectName: "resourceAvailable"
            label: popup.labels.resourceAvailable
            reading: popup.size(popup.sample?.ramFreeGb)
            high: popup.monitor.ramHigh
        }
        Detail {
            objectName: "resourceSwap"
            label: popup.labels.resourceSwap
            reading: popup.sample?.swapTotalGb === 0 ? popup.labels.resourceSwapOff
                : popup.usage(popup.sample?.swapUsedGb, popup.sample?.swapTotalGb)
        }
        Detail {
            objectName: "resourceDisk"
            label: popup.labels.resourceDisk.replace("{path}", () => popup.sample?.mountpoint || "")
            reading: Number.isFinite(popup.sample?.diskFreeGb)
                ? popup.labels.resourceFree.replace("{size}", popup.size(popup.sample.diskFreeGb)) : "—"
        }
    }
}
