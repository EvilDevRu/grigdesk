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
    readonly property bool working: provider.id === feed.checking
    readonly property bool confirmed: provider.id === panel.confirmed && !working && !stale
    readonly property bool paused: record?.retryAt > feed.now
    readonly property bool stale: feed.expired(record)
    readonly property int head: Skin.sizes.button + Skin.space.md
    readonly property string status: statusText()

    objectName: "usage-" + provider.id
    height: panel.small ? head + (missing ? Skin.space.xs : lines.height + Skin.space.row)
        : Math.max(Skin.sizes.row, lines.height + Skin.space.xxl)

    function stamp(time) {
        return Format.sameDate(time, feed.now) ? Format.time(time) : Format.date(time, true)
    }

    /**
     * Сначала показываем причину ожидания. При ошибке со старыми цифрами
     * указываем именно время данных, не время последней попытки.
     */
    function statusText() {
        if (working) {
            return labels.usageChecking
        }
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
            const state = record.state === "failed" ? labels.usageFailed : labels.usageStale
            return time ? state + " · " + time : state
        }

        if (!time || !Format.sameDate(measured, feed.now)) {
            return time
        }

        return labels.usageMeasured.replace("{time}", time)
    }

    Rectangle {
        x: Skin.sizes.border
        width: parent.width - x * 2
        height: parent.height
        color: Qt.alpha(Skin.colors.ok, 0.09)
        opacity: row.confirmed ? 1 : 0
        Behavior on opacity {
            NumberAnimation {
                duration: Skin.motion.feedback
            }
        }
    }

    Separator {
        visible: row.divided
        x: row.panel.inset
        width: parent.width - x * 2
    }

    Item {
        id: heading
        x: row.panel.inset
        width: (row.panel.small ? refreshAction.x : row.panel.first) - x - Skin.space.sm
        height: row.panel.small ? row.head : parent.height

        ProviderIcon {
            id: logo
            provider: row.provider.id
            providerColor: row.provider.color
            anchors.verticalCenter: parent.verticalCenter
            size: row.panel.small ? Skin.sizes.iconTitle : Skin.sizes.avatarSmall
        }

        Caption {
            id: title
            x: logo.width + Skin.space.row
            width: parent.width - x - (row.panel.small ? detail.width + Skin.space.sm : 0)
            text: row.provider.name
            font.weight: Skin.text.strong
            anchors.verticalCenter: parent.verticalCenter
            anchors.verticalCenterOffset: row.panel.small || row.missing ? 0 : -Skin.space.inlineGap
        }

        Caption {
            id: detail
            anchors.right: parent.right
            width: row.panel.small ? Math.min(implicitWidth, parent.width / 2) : parent.width - title.x
            visible: row.panel.small || !row.missing
            anchors.verticalCenter: parent.verticalCenter
            anchors.verticalCenterOffset: row.panel.small ? 0 : Skin.space.row
            horizontalAlignment: row.panel.small ? Text.AlignRight : Text.AlignLeft
            color: row.working ? Skin.colors.accent
                : row.stale || row.paused ? Skin.colors.pending : Skin.colors.muted
            font.pixelSize: Skin.text.meta
            text: row.status
        }
    }

    Column {
        id: lines
        x: row.panel.first
        y: row.panel.small ? row.head : (parent.height - height) / 2
        width: row.panel.end - x

        Repeater {
            model: row.entries

            delegate: UsageLine {
                required property var modelData
                entry: modelData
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
        height: parent.height
        text: row.status
        font.pixelSize: Skin.text.caption
        color: row.working ? Skin.colors.accent : Skin.colors.muted
    }

    DeskButton {
        id: refreshAction
        property real phase: 0

        objectName: "usageRefresh-" + row.provider.id
        anchors.right: parent.right
        anchors.rightMargin: row.panel.small ? Skin.space.sm : Skin.space.lg
        y: ((row.panel.small ? row.head : parent.height) - height) / 2
        visible: row.record?.state !== "unsupported"
        enabled: !row.feed.busy && !row.paused
        description: row.labels.usageRefresh.replace("{provider}", row.provider.name)
        symbol: row.confirmed ? "check" : "refresh"
        iconSize: Skin.sizes.iconSmall
        ink: row.confirmed ? Skin.colors.ok
            : row.missing || row.stale ? Skin.colors.accent : Skin.colors.muted
        flatStyle: true
        onClicked: row.feed.refresh(row.provider.id)
        onVisualFocusChanged: {
            if (visualFocus) {
                row.panel.reveal(row)
            }
        }

        rotation: row.working ? phase : 0
        NumberAnimation on phase {
            running: row.working && Skin.motion.feedback > 0
            from: 0
            to: 360
            duration: Skin.motion.details
            loops: Animation.Infinite
        }
    }
}
