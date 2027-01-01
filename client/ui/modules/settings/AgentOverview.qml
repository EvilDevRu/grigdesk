pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: summary

    required property var agents
    required property var providers

    readonly property var labels: agents.labels
    readonly property var cards: agents.cards
    readonly property int ready: cards.filter(card => card.available).length
    // В общей поставке достаточно одного подтверждения для всех карточек.
    // Считаем её один раз, даже если у первого участника платформа не поддерживается.
    readonly property var pending: {
        const updates = new Map()

        for (const card of cards) {
            if (card.updateAvailable) {
                updates.set(card.sharedProviders?.[0]?.id || card.id, card)
            }
        }

        return Array.from(updates.values())
    }
    readonly property int updates: pending.length
    readonly property bool compact: width < Skin.limits.usageStack
    readonly property bool checking: agents.session.reading?.action === "check"
    readonly property bool checked: feedback.running && !providers.problem && !providers.loading

    objectName: "settingsAgentOverview"
    spacing: Skin.space.lg

    onCheckingChanged: {
        if (!checking) {
            feedback.restart()
        }
    }
    Timer {
        id: feedback
        interval: Skin.motion.copied
    }

    GridLayout {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        columns: summary.compact ? 1 : 2
        columnSpacing: Skin.space.lg
        rowSpacing: Skin.space.sm

        RowLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.lg
            Caption {
                Layout.minimumWidth: 0
                text: summary.providers.loading && !summary.checking ? summary.labels.prefAgentLoading
                    : summary.labels.prefAgentReadyCount.replace("{ready}", summary.ready)
                        .replace("{total}", summary.cards.length)
                font.pixelSize: Skin.text.brand
                font.weight: Skin.text.strong
            }
            Badge {
                visible: summary.updates > 0
                labelText: summary.labels.prefUpdates + "  " + summary.updates
                tone: Skin.colors.pending
            }
            Item {
                Layout.fillWidth: true
            }
        }
        RowLayout {
            Layout.fillWidth: summary.compact
            spacing: Skin.space.sm
            DeskButton {
                objectName: "settingsAgentCheck"
                Layout.fillWidth: summary.compact
                Layout.minimumWidth: 0
                visible: summary.agents.pane.desk.localMode
                enabled: !summary.providers.loading && !summary.agents.pane.busy
                    && summary.agents.installer.available && !summary.agents.installer.busy
                text: summary.checking ? summary.labels.prefAgentChecking : summary.checked
                    ? summary.labels.prefChecked : summary.labels.prefCheck
                description: summary.labels.prefCheck
                symbol: summary.checked ? "check" : "search"
                ink: summary.checked ? Skin.colors.ok : Skin.colors.soft
                onClicked: summary.agents.session.load("providers", "", true, "check")
            }
            DeskButton {
                objectName: "settingsAgentRefresh"
                description: summary.labels.prefAgentRefresh
                symbol: "refresh"
                flatStyle: true
                enabled: !summary.providers.loading && !summary.agents.pane.busy
                onClicked: summary.providers.refresh()
            }
        }
    }

    Repeater {
        model: summary.pending.filter(card => card.sharedProviders?.length)
        SettingsHint {
            required property var modelData
            text: summary.agents.installer.sharedUpdate(modelData)
            subtle: true
        }
    }
    SettingsCard {
        inset: Skin.space.sm
        spacing: 0
        Repeater {
            model: summary.cards.length
            AgentOverviewRow {
                required property int index
                agents: summary.agents
                card: summary.cards[index]
                divided: index > 0
            }
        }
    }
}
