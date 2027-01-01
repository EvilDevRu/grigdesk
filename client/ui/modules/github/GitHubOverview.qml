pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: overview

    required property GitHubState stateModel
    readonly property var labels: stateModel.labels
    readonly property var status: stateModel.status
    readonly property bool connected: stateModel.connected
    readonly property bool missingHook: status?.reason === "githubCallback"
    readonly property bool enabling: connected && !stateModel.active && stateModel.ruleReady
        && stateModel.intakeKnown && stateModel.inbox
    readonly property bool compact: width < Skin.limits.panel
    readonly property int inset: compact ? Skin.space.xl : Skin.space.section
    readonly property int artWidth: width >= Skin.limits.split
        ? Math.min(Skin.sizes.githubArtwork, Math.round(width * 0.39)) : 0
    readonly property color tone: connected ? Skin.colors.ok
        : status?.reason || status?.connection === "degraded" ? Skin.colors.warn : Skin.colors.pending

    objectName: "github-overview"
    implicitHeight: details.implicitHeight + 2 * inset
    radius: Skin.radius.xl
    border.width: Skin.sizes.border
    border.color: Qt.tint(Skin.colors.line, Qt.alpha(Skin.colors.accent, 0.14))
    gradient: Gradient {
        orientation: Gradient.Horizontal
        GradientStop {
            position: 0
            color: Skin.colors.panel
        }
        GradientStop {
            position: 1
            color: Qt.tint(Skin.colors.side, Qt.alpha(Skin.colors.accent, 0.08))
        }
    }

    // Подключение может быть исправно и при выключенной очереди.
    // Отдельно различаем паузу, первое включение и отсутствие данных.
    function title() {
        if (!connected) {
            if (missingHook) {
                return labels.githubSetupRequired
            }
            if (status?.connection === "connecting") {
                return labels.githubPending
            }
            return status?.configured ? labels.githubNeedsCheck : labels.githubStart
        }
        if (!stateModel.inbox || !stateModel.intakeKnown) {
            return labels.githubUnknown
        }
        if (stateModel.active && !stateModel.ruleReady) {
            return labels.githubNeedsRule
        }
        if (stateModel.active) {
            return labels.githubLive
        }
        if (stateModel.paused) {
            return labels.githubPaused
        }
        return enabling ? labels.githubReady : labels.githubOff
    }

    // В шапке показываем ближайшее доступное действие. Состояние очереди
    // зависит от сохранённой версии правила, выбор в форме ещё не действует.
    function hint() {
        if (status?.cleanupPending) {
            return labels.prefGithubCleanup
        }
        if (status?.reason) {
            return labels[status.reason]
        }
        if (!connected) {
            if (status?.connection === "connecting") {
                return labels.githubWaiting
            }
            return status?.configured ? labels.githubCheckConnection : labels.githubSetup
        }
        if (stateModel.message === "githubProjectGone") {
            return labels.githubProjectGone
        }
        if (!stateModel.inbox) {
            return labels.githubEnableInbox
        }
        if (!stateModel.intakeKnown) {
            return labels.githubCheckInbox
        }
        if (stateModel.snapshot.rulesError) {
            return labels.tgRulesFailed
        }
        if (stateModel.dirty) {
            return labels.githubActiveRule
        }
        if (!stateModel.ruleReady) {
            return stateModel.snapshot.project ? labels.githubInvalidRule : labels.githubRuleHint
        }
        if (stateModel.active) {
            return labels.githubLiveHint
        }
        return stateModel.paused ? labels.githubPausedHint : labels.githubReadyHint
    }

    GitHubFlow {
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        width: overview.artWidth
        height: Math.min(parent.height - Skin.space.md, width / 2)
        visible: width > 0
        receiving: overview.stateModel.receiving
    }

    ColumnLayout {
        id: details
        x: overview.inset
        y: overview.inset
        width: Math.max(0, overview.width - 2 * overview.inset - overview.artWidth)
        spacing: Skin.space.md

        Flow {
            id: identity

            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.preferredWidth: details.width
            spacing: Skin.space.md

            RowLayout {
                width: Math.min(implicitWidth, identity.width)
                height: Math.max(implicitHeight, connection.implicitHeight)
                spacing: Skin.space.md

                Glyph {
                    name: overview.status?.fullName ? "repository" : "github"
                    ink: Skin.colors.accent
                    size: Skin.sizes.iconTitle
                }
                Caption {
                    objectName: "github-repository"
                    Layout.minimumWidth: 0
                    Layout.fillWidth: true
                    text: overview.status?.fullName || overview.labels.githubRepo
                    font.pixelSize: Skin.text.label
                    font.weight: Skin.text.strong
                    wrapMode: Text.Wrap
                    elide: Text.ElideNone
                }
            }

            RowLayout {
                id: connection

                spacing: Skin.space.md
                Dot {
                    color: overview.tone
                }
                Caption {
                    objectName: "github-status"
                    color: overview.tone
                    font.pixelSize: Skin.text.caption
                    text: overview.connected ? overview.labels.tgConnected
                        : overview.status?.connection === "connecting" ? overview.labels.githubConnecting
                        : overview.status?.connection === "disconnected" ? overview.labels.prefChannelOff
                        : overview.labels.tgDegraded
                }
                DeskButton {
                    objectName: overview.connected ? "github-settings" : ""
                    visible: overview.connected
                    symbol: "settings"
                    description: overview.labels.githubConnection
                    flatStyle: true
                    enabled: overview.stateModel.writer.available && !overview.stateModel.busy
                    onClicked: overview.stateModel.host.events.settings("github")
                }
            }
        }

        Caption {
            objectName: "github-headline"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: overview.title()
            font.pixelSize: overview.compact ? Skin.text.pageTitle : Skin.text.resourceValue
            font.weight: Skin.text.bold
            wrapMode: Text.Wrap
            elide: Text.ElideNone
        }
        Caption {
            objectName: "github-description"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: overview.hint()
            color: overview.status?.reason ? Skin.colors.warn : Skin.colors.soft
            wrapMode: Text.Wrap
            elide: Text.ElideNone
            lineHeight: Skin.text.reading
        }

        GridLayout {
            id: actions
            readonly property real pairWidth: inboxButton.implicitWidth + columnSpacing
                + (overview.connected ? intakeButton.implicitWidth : connectButton.implicitWidth)
            readonly property bool narrow: details.width < Math.max(Skin.limits.form, pairWidth)
            readonly property bool inboxFirst: overview.connected && !overview.enabling

            Layout.topMargin: Skin.space.md
            Layout.fillWidth: narrow
            Layout.maximumWidth: details.width
            Layout.alignment: Qt.AlignLeft
            columns: narrow ? 1 : 2
            columnSpacing: Skin.space.md
            rowSpacing: Skin.space.md

            DeskButton {
                id: connectButton
                objectName: overview.connected ? "" : "github-settings"
                visible: !overview.connected
                Layout.row: 0
                Layout.column: 0
                Layout.fillWidth: actions.narrow
                Layout.minimumWidth: 0
                text: overview.status?.configured || overview.missingHook
                    ? overview.labels.githubConnection : overview.labels.githubConnect
                symbol: overview.status?.configured || overview.missingHook ? "settings" : "github"
                enabled: overview.stateModel.writer.available && !overview.stateModel.busy
                primary: true
                onClicked: overview.stateModel.host.events.settings("github")
            }
            DeskButton {
                id: inboxButton
                objectName: "github-inbox"
                visible: overview.stateModel.inbox
                Layout.row: actions.narrow && !actions.inboxFirst ? 1 : 0
                Layout.column: actions.narrow || actions.inboxFirst ? 0 : 1
                Layout.fillWidth: actions.narrow
                Layout.minimumWidth: 0
                symbol: "inbox"
                text: overview.labels.githubOpenInbox
                primary: overview.connected && overview.stateModel.active
                onClicked: overview.stateModel.openInbox()
            }
            DeskButton {
                id: intakeButton
                objectName: "github-intake"
                visible: overview.stateModel.intakeKnown && overview.stateModel.inbox
                    && (overview.stateModel.active || overview.stateModel.ruleReady)
                Layout.row: actions.narrow && actions.inboxFirst ? 1 : 0
                Layout.column: !actions.narrow && actions.inboxFirst ? 1 : 0
                Layout.fillWidth: actions.narrow
                Layout.minimumWidth: 0
                enabled: overview.stateModel.canSwitch
                primary: overview.enabling
                symbol: overview.stateModel.active ? "pause" : "play"
                text: overview.stateModel.active
                    ? overview.labels.githubPause : overview.labels.githubActivate
                onClicked: overview.stateModel.switchIntake()
            }
        }
        Caption {
            visible: !overview.stateModel.desk.localMode
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            font.pixelSize: Skin.text.caption
            color: Skin.colors.pending
            text: overview.labels.tgDemo
            wrapMode: Text.Wrap
        }
    }
}
