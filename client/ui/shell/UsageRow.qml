pragma ComponentBehavior: Bound
import QtQuick
import "../components"
import "../services"
import "../theme"

Item {
    id: row

    required property var panel
    required property var provider
    required property bool divided

    readonly property var labels: panel.labels
    readonly property var feed: panel.feed
    readonly property var record: feed.readings.get(provider.id)
    readonly property var entries: record?.lines || []
    readonly property bool missing: entries.length === 0
    readonly property bool confirmed: confirmation.running && !stale && !refreshAction.refreshing
    readonly property bool paused: record?.retryAt > feed.now
    readonly property bool stale: feed.expired(record)
    readonly property string status: statusText()

    // При крупном масштабе оставляем имя и стрелку рядом. Если времени
    // замера не хватает места справа, отводим ему вторую строку под именем.
    readonly property bool statusBelow: !panel.small || heading.room < title.x
        + Math.ceil(title.implicitWidth) + Skin.space.sm + Math.ceil(statusSize.advanceWidth)
    readonly property int head: statusBelow ? Skin.sizes.row : Skin.sizes.button + Skin.space.md

    objectName: "usage-" + provider.id
    height: baseHeight + (resets.active ? resets.height + Skin.space.row : 0)
    readonly property real baseHeight: panel.small
        ? head + (missing ? Skin.space.xs : lines.height + Skin.space.row)
        : Math.max(Skin.sizes.row, lines.height + Skin.space.xxl)

    function stamp(time) {
        return Format.sameDate(time, feed.now) ? Format.time(time) : Format.date(time, true)
    }

    /**
     * Сначала показываем причину ожидания. При ошибке со старыми цифрами
     * указываем именно время данных, не время последней попытки.
     */
    function statusText() {
        if (paused) {
            return labels.usagePaused.replace("{time}", stamp(record.retryAt))
        }
        if (missing) {
            switch (record?.state) {
            case "unsupported":
                return labels.usageUnsupported
            case "auth_required":
                return labels.usageAuth
            case "blocked":
                return labels.usageBlocked
            case "rate_limited":
                return labels.usageThrottled
            case "unavailable":
            case "failed":
                return labels.usageFailed
            default:
                return labels.usageMissing
            }
        }

        const measured = record.measuredAt
        const time = measured ? stamp(measured) : ""
        if (stale) {
            const state = record.state === "failed" ? labels.usageFailed
                : record.state === "auth_required" ? labels.usageAuth : labels.usageStale
            return time ? state + " · " + time : state
        }

        if (!time || !Format.sameDate(measured, feed.now)) {
            return time
        }

        return labels.usageMeasured.replace("{time}", time)
    }

    Separator {
        visible: row.divided
        x: row.panel.inset
        width: parent.width - x * 2
    }

    Item {
        id: heading
        readonly property real room: width - (upgrade.visible ? upgrade.width : 0)
            - (login.visible ? login.width : 0)
        x: row.panel.inset
        width: (row.panel.small ? refreshAction.x : row.panel.first) - x - Skin.space.sm
        height: row.panel.small ? row.head : row.baseHeight

        ProviderIcon {
            id: logo
            provider: row.provider.id
            providerColor: row.provider.color
            anchors.verticalCenter: parent.verticalCenter
            size: row.panel.small ? Skin.sizes.iconTitle : Skin.sizes.avatarSmall

            ProviderUpdateDot {
                objectName: "usageUpdate-" + row.provider.id
                visible: !!row.provider.updateAvailable && !upgrade.visible
            }
        }

        Caption {
            id: title
            objectName: "usageName-" + row.provider.id
            readonly property real available: heading.room - x
                - (row.statusBelow ? 0 : detail.width + Skin.space.sm)
            x: logo.width + Skin.space.row
            width: Math.min(Math.ceil(implicitWidth), Math.max(0, available))
            text: row.provider.name
            font.weight: Skin.text.strong
            anchors.verticalCenter: parent.verticalCenter
            anchors.verticalCenterOffset: row.statusBelow && detail.visible ? -Skin.space.row : 0
        }

        component InlineAction: DeskButton {
            id: action

            anchors.verticalCenter: title.verticalCenter
            implicitHeight: Skin.touch ? Skin.sizes.button : Skin.sizes.iconArrow + Skin.space.sm * 2
            leftPadding: Skin.space.sm
            rightPadding: 0
            ink: hovered || down ? Skin.colors.accent : Skin.colors.muted
            background: ActionSurface {
                control: action
                highlighted: false
            }

            onVisualFocusChanged: {
                if (visualFocus) {
                    row.panel.reveal(row)
                }
            }
        }

        InlineAction {
            id: upgrade
            objectName: "usageUpgrade-" + row.provider.id
            anchors.left: title.right
            alignLeft: true
            visible: row.panel.desk.agentInstaller.canUpdate(row.provider)
            enabled: !row.panel.desk.agentInstaller.busy
            description: visible ? row.panel.desk.agentInstaller.updateLabel(row.provider) : ""
            symbol: "download"
            iconSize: Skin.sizes.iconArrow
            onClicked: row.panel.updateAgent(row.provider)
        }

        InlineAction {
            id: login
            objectName: "usageAccess-" + row.provider.id
            visible: !!row.provider.quotaLogin && (row.missing || row.record?.state === "auth_required")
            anchors.left: upgrade.visible ? upgrade.right : title.right
            description: visible ? row.labels.prefProfileManage + " · " + row.provider.quotaLogin : ""
            symbol: "key"
            iconSize: Skin.sizes.iconSmall
            onClicked: row.panel.openAccess(row.provider.id)
        }

        TextMetrics {
            id: statusSize
            text: row.status
            font: detail.font
        }
        Caption {
            id: detail
            objectName: "usageStatus-" + row.provider.id
            anchors.right: parent.right
            width: row.statusBelow ? Math.max(0, heading.width - title.x) : Math.ceil(statusSize.advanceWidth)
            visible: row.panel.small || !row.missing
            anchors.verticalCenter: parent.verticalCenter
            anchors.verticalCenterOffset: row.statusBelow ? Skin.space.row : 0
            horizontalAlignment: row.statusBelow ? Text.AlignLeft : Text.AlignRight
            color: row.stale || row.paused ? Skin.colors.pending : Skin.colors.muted
            font.pixelSize: Skin.text.meta
            text: row.status
        }
    }

    Column {
        id: lines
        x: row.panel.first
        y: row.panel.small ? row.head : (row.baseHeight - height) / 2
        width: row.panel.end - x

        Repeater {
            model: row.entries.length

            delegate: UsageLine {
                required property int index
                entry: row.entries[index] ?? ({})
                panel: row.panel
                stale: row.stale
                width: lines.width
            }
        }
    }

    Caption {
        visible: row.missing && !row.panel.small
        x: row.panel.first
        width: row.panel.end - x
        height: row.baseHeight
        text: row.status
        font.pixelSize: Skin.text.caption
        color: Skin.colors.muted
    }

    Loader {
        id: resets
        active: row.feed.active && row.feed.ready && row.provider.id.toLowerCase() === "codex"
        x: row.panel.inset
        y: row.baseHeight
        width: row.width - x * 2
        sourceComponent: ResetSummary {
            panel: row.panel
            count: row.record?.availableResets
            stale: row.stale
            onShowDetails: row.panel.reveal(row)
        }
    }

    Connections {
        target: row.feed
        function onCheckingChanged() {
            if (!row.feed.checking) {
                confirmation.stop()
            }
        }
        function onMeasured(provider) {
            if (row.visible && provider === row.provider.id) {
                confirmation.restart()
            }
        }
    }

    Timer {
        id: confirmation
        interval: Skin.motion.copied
    }

    DeskButton {
        id: refreshAction

        objectName: "usageRefresh-" + row.provider.id
        anchors.right: parent.right
        anchors.rightMargin: row.panel.small ? Skin.space.sm : Skin.space.lg
        y: ((row.panel.small ? row.head : row.baseHeight) - height) / 2
        visible: row.feed.ready && row.record?.state !== "unsupported"
        enabled: !row.feed.busy && !row.paused
        refreshing: !!row.feed.checking && row.feed.checking === row.provider.id
        opacity: row.paused ? Skin.sizes.disabled : 1
        description: row.labels.usageRefresh.replace("{provider}", row.provider.name)
        symbol: row.confirmed ? "check" : "refresh"
        iconSize: Skin.sizes.iconSmall
        ink: row.confirmed ? Skin.colors.ok
            : refreshing || row.missing || row.stale ? Skin.colors.accent : Skin.colors.muted
        flatStyle: true

        RotationAnimation {
            target: refreshAction.contentItem
            property: "rotation"
            running: refreshAction.visible && refreshAction.refreshing && Skin.motion.spin > 0
            from: 0
            to: 360
            duration: Skin.motion.spin
            loops: Animation.Infinite
            onStopped: refreshAction.contentItem.rotation = 0
        }

        onClicked: row.feed.refresh(row.provider.id)
        onVisualFocusChanged: {
            if (visualFocus) {
                row.panel.reveal(row)
            }
        }
    }
}
