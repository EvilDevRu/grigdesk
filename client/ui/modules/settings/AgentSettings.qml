pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: view
    required property var pane
    readonly property var labels: pane.labels
    readonly property var session: pane.session
    readonly property int tab: pane.tab
    readonly property var cards: providers.page.items || []
    readonly property var agent: cards.find(item => item.id === pane.provider) || cards[0] || null
    readonly property bool compact: width < Skin.limits.panel || cards.length > 4
    readonly property bool selecting: tab !== 3 && !!agent
    readonly property bool allModels: !!session.value("prefs", "showAllModels")
    readonly property var models: (agent?.models || []).filter(m => !m.hidden && !m.nonChat
        && (!m.extra || allModels))

    spacing: Skin.space.xl

    function status(card) {
        return card?.available ? labels.prefReady : card?.installed ? labels.prefNeedsLogin
            : labels.prefNotInstalled
    }

    function choose(id) {
        pane.target = ""
        pane.provider = id
        pane.message = ""
    }

    SettingsResource {
        id: providers
        pane: view.pane
        resource: "providers"
    }
    SettingsHint {
        visible: providers.ready && !view.cards.length
        text: view.labels.prefNoAgents
    }
    DeskButton {
        visible: providers.ready && !view.cards.length && !providers.problem
        enabled: !providers.loading
        symbol: "refresh"
        text: view.labels.prefRefresh
        onClicked: providers.refresh()
    }
    RowLayout {
        Layout.fillWidth: true
        visible: view.selecting && view.compact
        spacing: Skin.space.lg
        ProviderIcon {
            provider: view.agent?.id || ""
            providerColor: view.agent?.color || ""
        }
        Choice {
            objectName: "settingsAgentChoice"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            label: view.labels.prefProvider
            items: view.cards.map(item => ({id: item.id, label: item.name || item.id}))
            value: view.agent?.id || ""
            onPicked: id => view.choose(id)
        }
    }

    RowLayout {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        visible: view.selecting && !view.compact
        spacing: Skin.space.lg
        Repeater {
            model: view.cards
            AbstractButton {
                id: card
                required property var modelData
                readonly property bool selected: modelData.id === view.agent?.id
                objectName: "settingsAgent-" + modelData.id
                Layout.fillWidth: true
                Layout.preferredWidth: 1
                Layout.minimumWidth: 0
                implicitHeight: Skin.sizes.settingsLine + Skin.space.xl
                padding: Skin.space.xl
                Accessible.name: modelData.name || modelData.id
                Accessible.checked: selected
                onClicked: view.choose(modelData.id)
                background: ActionSurface {
                    control: card
                    selected: card.selected
                    radius: Skin.radius.lg
                    idle: Skin.colors.side
                    border.width: card.selected ? Skin.sizes.emphasis : Skin.sizes.border
                    border.color: card.selected || card.visualFocus ? Skin.colors.accent : Skin.colors.line
                }
                contentItem: RowLayout {
                    spacing: Skin.space.lg
                    ProviderIcon {
                        provider: card.modelData.id
                        providerColor: card.modelData.color
                        size: Skin.sizes.avatarRow
                    }
                    ColumnLayout {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        spacing: Skin.space.tiny
                        Caption {
                            Layout.fillWidth: true
                            text: card.Accessible.name
                            font.pixelSize: Skin.text.compactTitle
                            font.weight: Skin.text.strong
                        }
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: Skin.space.sm
                            Dot { color: availability.color }
                            Caption {
                                id: availability
                                Layout.fillWidth: true
                                Layout.minimumWidth: 0
                                text: view.status(card.modelData)
                                font.pixelSize: Skin.text.caption
                                color: card.modelData.available ? Skin.colors.ok : Skin.colors.pending
                            }
                        }
                    }
                    Glyph {
                        visible: card.selected
                        name: "check"
                        ink: Skin.colors.accent
                    }
                }
            }
        }
    }

    SettingsRows {
        pane: view.pane
    }
    ColumnLayout {
        visible: view.tab === 0 && !!view.agent
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        spacing: Skin.space.panel

        SettingsCard {
            SettingsDetail {
                title: view.labels.prefAuthStatus
                value: [view.status(view.agent), view.agent?.authLabel].filter(Boolean).join("  ·  ")
                ink: view.agent?.available ? Skin.colors.ok : Skin.colors.pending
            }
            SettingsDetail {
                title: view.labels.prefInstalledVersion
                value: view.agent?.version || "—"
            }
            SettingsDetail {
                visible: !!view.agent?.latest
                title: view.labels.prefLatest
                value: view.agent?.latest || ""
            }
            SettingsDetail {
                title: view.labels.prefModels
                value: String(view.agent?.models?.filter(m => !m.hidden && !m.nonChat).length || 0)
            }
        }
        GridLayout {
            Layout.fillWidth: true
            columns: view.width < Skin.limits.usageStack ? 1 : 3
            rowSpacing: Skin.space.md
            columnSpacing: Skin.space.lg
            DeskButton {
                visible: !!view.agent?.accessProfiles.supported
                symbol: "key"
                primary: true
                text: view.labels.prefProfileManage
                enabled: !view.pane.busy
                onClicked: view.pane.go("agents", 1)
            }
            DeskButton {
                text: view.labels.prefInstall
                enabled: !view.pane.busy
                onClicked: view.pane.go("agents", 4)
            }
            DeskButton {
                flatStyle: true
                text: view.labels.prefRefresh
                symbol: "refresh"
                enabled: !providers.loading
                onClicked: providers.refresh()
            }
        }
    }

    Loader {
        active: view.tab === 1 && !!view.agent
        visible: active
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        sourceComponent: AccessProfiles {
            pane: view.pane
            agent: view.agent
        }
    }
    ColumnLayout {
        visible: view.tab === 2 && !!view.agent
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        spacing: Skin.space.lg
        SettingsHint {
            visible: !view.models.length
            text: view.labels.prefNoModels
        }
        Repeater {
            model: view.tab === 2 ? view.models : []
            SettingsCard {
                id: modelCard
                required property var modelData
                spacing: Skin.space.sm
                RowLayout {
                    Layout.fillWidth: true
                    Caption {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        text: modelCard.modelData.name || modelCard.modelData.id
                        font.pixelSize: Skin.text.brand
                        font.weight: Skin.text.strong
                        wrapMode: Text.Wrap
                    }
                    Caption {
                        visible: !!modelCard.modelData.extra
                        text: view.labels.prefOldModel
                        color: Skin.colors.muted
                    }
                }
                SettingsDetail {
                    visible: !!modelCard.modelData.context
                    title: view.labels.prefModelContext
                    value: Number(modelCard.modelData.context).toLocaleString(Qt.locale(), "f", 0)
                }
                SettingsDetail {
                    visible: !!modelCard.modelData.efforts?.length
                    title: view.labels.effort
                    value: (modelCard.modelData.efforts || []).map(k => view.labels[k] || k).join("  ·  ")
                }
            }
        }
        DeskButton {
            text: view.labels.prefModelSelect + "   ›"
            Layout.maximumWidth: view.width
            flatStyle: true
            ink: Skin.colors.accent
            enabled: !view.pane.busy
            onClicked: view.pane.go("messages", 0, "preferred")
        }
    }
    Loader {
        active: view.tab === 3
        visible: active
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        sourceComponent: SettingsUsage { pane: view.pane }
    }
    Loader {
        active: view.tab === 4 && !!view.agent
        visible: active
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        sourceComponent: AgentInstallation {
            pane: view.pane
            agent: view.agent
        }
    }
    ColumnLayout {
        visible: view.tab === 5 && !!view.agent
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        spacing: 0

        SettingsHint {
            visible: !view.agent?.settings?.length
            text: view.labels.prefNotSupported
        }
        Repeater {
            model: view.tab === 5 ? view.agent?.settings || [] : []
            SettingRow {
                required property var modelData
                pane: view.pane
                field: view.pane.book.dynamic(view.agent, modelData, "providers")
            }
        }
    }
    SettingsResource {
        id: mcp
        pane: view.pane
        resource: "mcp"
        entity: view.agent?.id || ""
        requested: view.tab === 6 && !!view.agent?.mcp
    }
    ColumnLayout {
        visible: view.tab === 6 && !!view.agent
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        spacing: Skin.space.lg

        SettingsHint {
            objectName: "settingsMcpHint"
            visible: !view.agent?.mcp || mcp.page.info?.servers?.length === 0
            text: !view.agent?.mcp ? view.labels.settingsNoMcp : view.labels.prefNoMcpItems
        }
        Repeater {
            model: mcp.page.info?.servers || []
            SettingsDetail {
                required property var modelData
                objectName: "settingsMcp-" + modelData.name
                title: modelData.name
                value: [modelData.scope, modelData.state].filter(Boolean).join("  ·  ")
            }
        }
        DeskButton {
            visible: !!view.agent?.mcp
            enabled: !mcp.loading
            text: view.labels.prefRefresh
            symbol: "refresh"
            flatStyle: true
            onClicked: mcp.refresh()
        }
    }
}
