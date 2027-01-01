pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../components"
import "../services"
import "../theme"
import "../state"

Rectangle {
    id: bar
    required property Navigation nav
    required property int notificationCount
    required property bool notificationsOpen
    required property Operations operations
    required property int navigationWidth
    required property int frameInset
    required property string pipelineGroup

    signal showNotifications()
    signal showPipeline(string group)

    // Резервируем место для повторной загрузки и операций до выбора подписей.
    // Расчёт не зависит от текста, который исчезает при сужении окна.
    readonly property int extra: operations.visible.length + (nav.error ? 1 : 0)
    readonly property int normalGap: nav.phone ? Skin.space.xs : Skin.space.tool
    readonly property real available: width - frameInset
        - extra * (Skin.sizes.button + normalGap)
    readonly property bool small: available < Skin.limits.narrowBar
    readonly property bool crowded: available < Skin.limits.barLogo + providers.timerSlot
        + (nav.phone && providers.timerSlot ? Skin.sizes.button : 0)
        + (nav.phone && help.visible ? Skin.sizes.button : 0)
    readonly property int minimumAction: Skin.touch ? Skin.sizes.button - Skin.space.xs : Skin.space.section
    readonly property var desk: nav.desk
    readonly property var labels: nav.labels
    readonly property alias usagePanel: providers.panel
    readonly property alias resourcePopup: details
    readonly property var machineMenu: connectionLoader.item
    readonly property var machines: desk.machines
    implicitHeight: Skin.sizes.bar
    color: Skin.colors.rail

    onVisibleChanged: {
        if (!visible && details.visible) {
            details.close()
        }
    }

    // Растягиваем градиент вдоль шапки. В узком окне ограничиваем его
    // левой половиной панели, чтобы сохранить фон кнопок управления окном.
    Canvas {
        objectName: "windowGlow"
        readonly property color glow: Skin.colors.windowGlow

        anchors.left: parent.left
        anchors.top: parent.top
        height: parent.height
        width: Math.min(bar.width / 2, height * 7)
        visible: mark.visible
        Accessible.ignored: true

        onGlowChanged: requestPaint()
        onWidthChanged: requestPaint()
        onHeightChanged: requestPaint()
        onVisibleChanged: requestPaint()

        onPaint: {
            const ctx = getContext("2d")

            ctx.reset()
            ctx.scale(width / height, 1.52)

            const wash = ctx.createRadialGradient(0, 0, 0, 0, 0, height)

            wash.addColorStop(0, glow)
            wash.addColorStop(0.48, Qt.alpha(glow, glow.a * 0.47))
            wash.addColorStop(0.82, Qt.alpha(glow, glow.a * 0.1))
            wash.addColorStop(1, Qt.alpha(glow, 0))
            ctx.fillStyle = wash
            ctx.fillRect(0, 0, height, height)
        }
    }

    ResourceMonitor {
        id: readings
        reader: bar.desk.readers.resources
        port: bar.desk.port
        watching: bar.visible && bar.desk.visible && bar.desk.visibility !== Window.Minimized
    }

    ResourcePopup {
        id: details
        trigger: resources
        anchorX: actions.mapToItem(parent, resources.x + resources.width / 2, 0).x
        monitor: readings
        language: bar.desk.language
        labels: bar.labels
    }

    component BarAction: DeskButton {
        Layout.fillWidth: true
        Layout.minimumWidth: bar.crowded ? bar.minimumAction : implicitWidth
        Layout.maximumWidth: implicitWidth
    }

    RowLayout {
        id: actions
        anchors.fill: parent
        anchors.rightMargin: bar.frameInset + spacing
        // Один отступ с обеих сторон разделителей, включая рамку окна.
        // При нехватке места все блоки сближаются одновременно.
        spacing: bar.crowded ? Skin.space.hairline : bar.small ? Skin.space.micro : bar.normalGap

        RowLayout {
            id: leading
            Layout.leftMargin: bar.crowded ? Skin.space.xs : bar.nav.phone ? Skin.space.md : 0
            Layout.fillWidth: true
            Layout.fillHeight: true
            spacing: actions.spacing

            GrigDeskMark {
                id: mark
                objectName: "windowMark"
                visible: !bar.crowded
                Layout.preferredWidth: bar.nav.phone ? 23 : bar.navigationWidth
                Layout.preferredHeight: bar.nav.phone ? 23 : 26
                Layout.rightMargin: bar.nav.phone ? 0 : Skin.space.tiny
                Accessible.role: Accessible.Graphic
                Accessible.name: "GrigDesk"
            }
            DeskButton {
                objectName: "collapseList"
                visible: !bar.desk.compact && bar.nav.inChat && !bar.desk.focusMode
                flatStyle: true
                symbol: "panel"
                description: bar.labels.panel
                selected: bar.desk.collapsed
                onClicked: bar.desk.collapsed = !bar.desk.collapsed
            }
            DeskButton {
                objectName: "focusMode"
                visible: bar.desk.canFocus || bar.desk.focusMode
                flatStyle: true
                selected: bar.desk.focusMode
                symbol: selected ? "restore" : "focus"
                description: (selected ? bar.labels.exitFocus : bar.labels.focusMode)
                    + "   " + Commands.focusMode
                onClicked: bar.desk.focusMode = !bar.desk.focusMode
            }
            ProviderStrip {
                id: providers
                Layout.fillWidth: true
                Layout.fillHeight: true
                // Сначала сворачиваем шкалы в значок. В тесной шапке с активными
                // операциями их кнопки сохраняют приоритет перед лимитами.
                Layout.minimumWidth: !bar.extra && (total || timers.present)
                    ? foldedWidth + clockSlot : bar.small ? Skin.space.tiny : Skin.space.md
                Layout.preferredWidth: (total ? compactWidth : Skin.space.gutter) + timerSlot
                desk: bar.desk
                phone: bar.nav.phone
                draggable: bar.frameInset > 0
                blockGap: actions.spacing
                // Минимум сохраняет кнопку часов даже рядом с колокольчиком.
                // Место для отдельной паузы просим только в желаемой ширине.
                readonly property int foldedWidth: total ? compactWidth : padding
                readonly property int clockSlot: timers.present ? Skin.sizes.button + bar.normalGap : 0
                readonly property int timerSlot: timers.present ? clockSlot + Skin.sizes.button : 0
                rightInset: indicators.width ? indicators.width + indicators.spacing : 0

                Row {
                    id: indicators
                    objectName: "boardAndPipeline"
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.right: parent.right
                    spacing: actions.spacing
                    readonly property real available: providers.width - providers.foldedWidth - spacing

                    // Видимость разделителя зависит от самих счётчиков, поэтому
                    // при выборе раскладки учитываем его размер заранее.
                    readonly property real pipelineRoom: available
                        - (providers.phone ? 0 : spacing + divider.implicitWidth)

                    PipelineStrip {
                        id: pipelines
                        labels: bar.labels
                        counts: bar.desk.taskRuns.counts
                        group: bar.pipelineGroup
                        room: indicators.pipelineRoom - (timers.width ? timers.width + indicators.spacing : 0)
                        onOpenRequested: group => bar.showPipeline(group)
                    }
                    Separator {
                        id: divider
                        objectName: "pipelineSeparator"
                        visible: pipelines.visible && !providers.phone
                        vertical: true
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    TimerStrip {
                        id: timers
                        labels: bar.labels
                        timers: bar.desk.boardTimers
                        // Номер задачи может уступить место четырём числам.
                        // Длительность и кнопка паузы при этом остаются видны.
                        readonly property real withCounters: indicators.pipelineRoom
                            - pipelines.stackedWidth - indicators.spacing
                        room: task && !paused && withCounters >= timeWidth
                            ? withCounters : indicators.available
                    }
                }
            }
            BarAction {
                objectName: "retryMenu"
                visible: !!bar.nav.error
                flatStyle: true
                symbol: "refresh"
                description: bar.labels.menuError + " · " + bar.labels.retry
                ink: Skin.colors.warn
                enabled: !bar.nav.loading
                onClicked: bar.nav.refresh(false)
            }
            Repeater {
                model: bar.operations.visible
                delegate: BarAction {
                    required property var modelData
                    objectName: "operation-" + modelData.symbol
                    symbol: modelData.symbol
                    selected: true
                    text: bar.desk.compact || bar.available < Skin.limits.barJobLabels ? "" : modelData.label
                    Layout.minimumWidth: text ? Math.min(implicitWidth, Skin.sizes.button + Skin.space.gutter)
                        : bar.crowded ? bar.minimumAction : implicitWidth
                    description: modelData.description
                    onClicked: modelData.activate()
                }
            }
        }

        ResourceButton {
            id: resources
            // Выбираем ширину до раскладки. Если обе шкалы не помещаются,
            // свободное место целиком возвращается исполнителям и счётчикам.
            readonly property bool full: !bar.nav.phone && actions.width >= leading.Layout.leftMargin
                + leading.implicitWidth + implicitWidth + trailing.implicitWidth + 2 * actions.spacing
            Layout.fillWidth: true
            Layout.minimumWidth: full ? implicitWidth : bar.minimumAction
            Layout.maximumWidth: full ? implicitWidth : Skin.sizes.button
            monitor: readings
            labels: bar.labels
            expanded: details.visible
            onClicked: details.open()
        }

        RowLayout {
            id: trailing
            Layout.fillWidth: true
            Layout.maximumWidth: implicitWidth
            spacing: actions.spacing

            BarAction {
                id: computer
                objectName: "connectionStatus"
                hoverEnabled: true
                readonly property string title: bar.machines
                    ? bar.machines.title(bar.machines.current, bar.labels) : bar.labels.demo
                Layout.maximumWidth: bar.small ? Skin.sizes.button
                    : Math.min(implicitWidth, Math.max(100, bar.available * 0.32))
                Layout.minimumWidth: bar.small ? bar.minimumAction : Skin.sizes.button
                symbol: bar.desk.returnToPairing ? "back" : bar.machines?.current < 0 ? "rack" : "server"
                flatStyle: true
                dropdown: !!bar.machines && !bar.nav.phone
                enabled: !!bar.machines || !!bar.desk.returnToPairing
                selected: !!bar.machineMenu?.visible
                text: bar.small || (bar.desk.returnToPairing && bar.nav.phone) ? ""
                    : bar.machines && !bar.machines.online ? bar.labels.offlineState : title
                font.pixelSize: Skin.text.body
                description: bar.desk.returnToPairing ? bar.labels.leaveDemo
                    : bar.labels.connection + " · " + title
                ink: bar.desk.returnToPairing ? Skin.colors.accent
                    : !bar.machines ? Skin.colors.muted : bar.machines.switching ? Skin.colors.pending
                    : bar.machines.online ? Skin.colors.ok : Skin.colors.warn
                onClicked: {
                    if (bar.desk.returnToPairing) {
                        bar.desk.close()
                    } else {
                        bar.machineMenu.open()
                    }
                }
                Loader {
                    id: connectionLoader
                    active: !!bar.machines
                    sourceComponent: ConnectionMenu {
                        machines: bar.machines
                        labels: bar.labels
                        language: bar.desk.language
                        reader: bar.desk.readers.devicePairing
                        relayReader: bar.desk.readers.relay
                        trigger: computer
                        onDevicesRequested: bar.desk.settings("devices")
                    }
                }
            }
            Separator {
                objectName: "connectionSeparator"
                vertical: true
                visible: !bar.nav.phone
            }
            BarAction {
                objectName: "notifications"
                flatStyle: true
                symbol: "bell"
                selected: bar.notificationsOpen
                description: bar.labels.notificationsTitle + " · " + bar.notificationCount
                onClicked: bar.showNotifications()

                Rectangle {
                    anchors.top: parent.top
                    anchors.right: parent.right
                    visible: bar.notificationCount > 0
                    width: Math.max(height, number.implicitWidth + Skin.space.sm)
                    height: Skin.sizes.notificationBadge
                    radius: height / 2
                    color: Skin.colors.accent
                    Caption {
                        id: number
                        objectName: "notificationCount"
                        anchors.centerIn: parent
                        text: bar.notificationCount > 99 ? "99+" : String(bar.notificationCount)
                        font.pixelSize: Skin.text.overline
                        font.weight: Skin.text.bold
                        color: Skin.colors.accentInk
                    }
                }
            }
            BarAction {
                id: help
                objectName: "help"
                // Лимиты и работающий таймер остаются на виду даже при ширине 320.
                // В тесном окне справка всегда доступна в заголовке настроек.
                visible: !bar.nav.phone || (!bar.extra && bar.width >= Skin.limits.narrowBar
                    && (!timers.present || !!timers.task))
                description: bar.labels.guideTitle + "   " + Commands.help
                enabled: bar.desk.connected
                flatStyle: true
                symbol: "help"
                onClicked: bar.desk.help()
            }
            BarAction {
                objectName: "settings"
                description: bar.labels.settings
                flatStyle: true
                symbol: "settings"
                onClicked: bar.desk.settings()
            }
        }
    }
}
