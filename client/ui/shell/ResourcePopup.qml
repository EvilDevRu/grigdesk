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

    // Раскрытие переживает очередные снимки и сбрасывается при закрытии панели
    // и смене подключения: новая машина начинается с приоритетных разделов.
    property bool expanded: false

    // Ёмкость разделов сервер измеряет реже процессора и памяти. Пока значения
    // совпадают, держим прежний массив: строки и подсказки под курсором не должны
    // пересоздаваться с каждым двухсекундным опросом.
    property var disks: []

    readonly property var sample: monitor.sample
    readonly property var shown: expanded ? disks : disks.slice(0, compactDisks)
    readonly property int compactDisks: 3
    readonly property real scarceGb: 10
    readonly property real lowGb: 30
    readonly property bool hiddenAlarm: !expanded
        && disks.slice(compactDisks).some(disk => Number.isFinite(disk.freeGb) && disk.freeGb < scarceGb)
    readonly property real edge: Skin.space.md * scale
    readonly property string period: !sample ? monitor.failure ? labels.resourceUnavailable : labels.loading
        : monitor.stale ? labels.resourceStale.replace("{time}", Format.time(monitor.lastTime))
        : monitor.port ? labels.resourceMinute : labels.demo
    readonly property real naturalHeight: topPadding + header.height + body.implicitHeight + bottomPadding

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
    // Шапка панели закреплена. Остальное содержимое прокручивается, когда окну
    // не хватает высоты с учётом масштаба, положения шапки и нижнего отступа.
    height: Math.min(naturalHeight, (parent.height - y) / scale - Skin.space.md)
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

    onOpened: {
        view.contentY = 0
    }

    onClosed: {
        expanded = false
        if (trigger.visible) {
            trigger.forceActiveFocus()
        }
    }

    onSampleChanged: takeSample()

    Component.onCompleted: takeSample()

    Connections {
        target: popup.monitor

        function onPortChanged() {
            popup.expanded = false
        }
    }

    /**
     * Сравниваем разделы по значениям, а не по ссылке на массив очередного снимка.
     * Снимок приходит из C++ последовательностью, поэтому копируем её в массив.
     * Пустой или отсутствующий список очищает блок разделов.
     */
    function takeSample() {
        const list = sample?.disks
        const next = list && typeof list.length === "number" ? Array.prototype.slice.call(list) : []
        if (disks.length !== next.length || !disks.every((disk, index) => {
            const fresh = next[index]
            return !!fresh && disk.mountpoint === fresh.mountpoint && !!disk.dataHome === !!fresh.dataHome
                && disk.freeGb === fresh.freeGb && disk.totalGb === fresh.totalGb
                && disk.usedGb === fresh.usedGb && disk.percent === fresh.percent
        })) {
            disks = next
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
     * Пороги свободного места совпадают с веб-версией и сравниваются до округления:
     * меньше 10 ГБ — красный, меньше 30 — жёлтый, иначе акцент. Неизвестное значение
     * остаётся нейтральным и не превращается в ноль.
     */
    function diskTone(free) {
        if (!Number.isFinite(free)) {
            return Skin.colors.muted
        }
        return free < scarceGb ? Skin.colors.warn : free < lowGb ? Skin.colors.pending : Skin.colors.accent
    }

    /**
     * Подсказка строки раздела называет полный путь, а занятый и общий объём,
     * свободное место и процент добавляет только при наличии этих данных.
     */
    function diskTip(disk) {
        const parts = []
        if (Number.isFinite(disk.usedGb) && Number.isFinite(disk.totalGb)) {
            parts.push(labels.resourceDiskTipUsed.replace("{used}", number(disk.usedGb))
                .replace("{total}", number(disk.totalGb)))
        }
        if (Number.isFinite(disk.freeGb)) {
            parts.push(labels.resourceFree.replace("{size}", size(disk.freeGb)))
        }
        if (Number.isFinite(disk.percent)) {
            parts.push(labels.resourceDiskTipPercent.replace("{percent}", Format.percent(disk.percent)))
        }
        return parts.length ? disk.mountpoint + "\n" + parts.join(" · ") : disk.mountpoint
    }

    function threads(count) {
        return Format.plural(language, count, labels.resourceThread,
            labels.resourceThreadsFew, labels.resourceThreads)
    }

    function moreDisks(count) {
        return Format.plural(language, count, labels.resourceMoreDisk,
            labels.resourceMoreDisksFew, labels.resourceMoreDisks)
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

    /**
     * Строка раздела: точка монтирования слева, свободное место справа, под ними
     * тонкая полоса занятого места на всю ширину. Полоса берёт процент сервера,
     * поэтому резерв файловой системы не искажает долю. Раздел данных GrigDesk
     * получает приглушённую подпись, а подсказка называет полный путь.
     */
    component Partition: ColumnLayout {
        id: partition

        required property int index
        required property var modelData
        readonly property var disk: partition.modelData
        readonly property bool known: Number.isFinite(disk.freeGb)
        readonly property color ink: known ? popup.diskTone(disk.freeGb) : Skin.colors.muted

        objectName: "resourceDisk-" + index
        Layout.fillWidth: true
        Layout.topMargin: Skin.space.sm
        spacing: Skin.space.micro

        Item {
            Layout.fillWidth: true
            Layout.preferredHeight: Skin.text.body + Skin.space.sm

            HoverHandler {
                id: hint
            }
            ToolTip.visible: hint.hovered
            ToolTip.text: Format.tooltip(popup.diskTip(partition.disk))
            ToolTip.delay: Skin.motion.hint

            // Ряд пути занимает столько, сколько нужно подписи раздела данных,
            // и сокращается многоточием только при нехватке места до значения.
            RowLayout {
                anchors.left: parent.left
                anchors.verticalCenter: parent.verticalCenter
                width: Math.min(implicitWidth, value.x - Skin.space.md)
                spacing: Skin.space.xs

                Caption {
                    objectName: "resourceDiskPath"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: partition.disk.mountpoint
                }
                Caption {
                    objectName: "resourceDiskData"
                    visible: !!partition.disk.dataHome
                    color: Skin.colors.muted
                    font.pixelSize: Skin.text.caption
                    text: popup.labels.resourceDataDisk
                }
            }

            Caption {
                id: value
                objectName: "resourceDiskFree"
                anchors.right: parent.right
                anchors.verticalCenter: parent.verticalCenter
                horizontalAlignment: Text.AlignRight
                font.weight: Skin.text.medium
                font.features: ({ "tnum": 1 })
                color: partition.ink
                text: popup.size(partition.disk.freeGb)
            }
        }

        ProgressTrack {
            objectName: "resourceDiskBar"
            Layout.fillWidth: true
            implicitHeight: Skin.space.tiny
            radius: height / 2
            value: Number.isFinite(partition.disk.percent) ? partition.disk.percent / 100 : 0
            fill: partition.ink
        }
    }

    /**
     * Кнопка раскрывает все разделы внутри панели и превращается в «Свернуть».
     * Значок тревоги обозначает почти заполненный раздел, скрытый за пределами
     * первых трёх строк; подсказка поясняет причину.
     */
    component Toggle: AbstractButton {
        id: toggle

        Layout.fillWidth: true
        Layout.topMargin: Skin.space.xs
        implicitHeight: Skin.sizes.button
        padding: 0
        hoverEnabled: true
        Accessible.name: text + (popup.hiddenAlarm ? " · " + popup.labels.resourceHiddenDiskFull : "")
        ToolTip.visible: hovered && popup.hiddenAlarm
        ToolTip.text: popup.labels.resourceHiddenDiskFull
        ToolTip.delay: Skin.motion.hint
        onClicked: popup.expanded = !popup.expanded

        background: ActionSurface {
            control: toggle
            idle: "transparent"
        }
        contentItem: Item {
            implicitWidth: caption.implicitWidth
            implicitHeight: caption.implicitHeight

            RowLayout {
                id: caption
                anchors.centerIn: parent
                width: Math.min(implicitWidth, parent.width)
                spacing: Skin.space.sm

                Glyph {
                    objectName: "resourceDisksAlarm"
                    visible: popup.hiddenAlarm
                    name: "alert"
                    size: Skin.sizes.iconDetail
                    ink: Skin.colors.warn
                }
                Caption {
                    objectName: "resourceDisksToggleText"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    horizontalAlignment: Text.AlignRight
                    text: toggle.text
                    color: toggle.hovered ? Skin.colors.ink : Skin.colors.muted
                    font.pixelSize: Skin.text.caption
                    font.weight: Skin.text.medium
                }
                Glyph {
                    objectName: "resourceDisksArrow"
                    name: "arrow"
                    size: Skin.sizes.iconArrow
                    rotation: popup.expanded ? 180 : 0
                    ink: toggle.hovered ? Skin.colors.ink : Skin.colors.muted
                }
            }
        }
    }

    contentItem: Item {
        objectName: "resourceContent"

        Item {
            id: header
            width: parent.width
            height: heading.height

            RowLayout {
                id: heading
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.rightMargin: -Skin.space.row
                height: Skin.sizes.button + Skin.space.lg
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
        }

        Flickable {
            id: view
            objectName: "resourceScroll"
            anchors.top: header.bottom
            anchors.bottom: parent.bottom
            width: parent.width
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            contentHeight: body.implicitHeight
            ScrollBar.vertical: ScrollBar {}

            ColumnLayout {
                id: body
                width: view.width
                spacing: 0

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

                Separator {
                    objectName: "resourceDisksSeparator"
                    Layout.fillWidth: true
                    Layout.bottomMargin: Skin.space.row
                    visible: popup.disks.length > 0
                }

                // Заголовок «Свободно» общий для столбца, поэтому строки раздела
                // повторяют только точку монтирования и само значение.
                ColumnLayout {
                    objectName: "resourceDisks"
                    Layout.fillWidth: true
                    visible: popup.disks.length > 0
                    spacing: 0

                    RowLayout {
                        objectName: "resourceDisksHead"
                        Layout.fillWidth: true
                        spacing: Skin.space.md

                        Caption {
                            objectName: "resourceDisksTitle"
                            Layout.fillWidth: true
                            color: Skin.colors.muted
                            font.pixelSize: Skin.text.caption
                            text: popup.labels.resourceDisks
                        }
                        Caption {
                            objectName: "resourceFreeSpace"
                            horizontalAlignment: Text.AlignRight
                            color: Skin.colors.muted
                            font.pixelSize: Skin.text.caption
                            text: popup.labels.resourceFreeSpace
                        }
                    }

                    Repeater {
                        model: popup.shown

                        Partition {}
                    }

                    Toggle {
                        objectName: "resourceDisksToggle"
                        visible: popup.disks.length > popup.compactDisks
                        text: popup.expanded ? popup.labels.resourceCollapseDisks
                            : popup.moreDisks(popup.disks.length - popup.compactDisks)
                    }
                }
            }
        }
    }
}
