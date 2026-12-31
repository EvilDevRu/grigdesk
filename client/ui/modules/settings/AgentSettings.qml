pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: view
    required property var pane
    readonly property var labels: pane.labels
    readonly property var session: pane.session
    readonly property int tab: pane.tab
    readonly property var cards: catalog.page.items || []
    readonly property string selected: pane.provider || pane.desk.selected?.modelRef?.provider || ""
    readonly property var agent: cards.find(item => item.id === selected) || cards[0] || null
    readonly property var installer: pane.desk.agentInstaller
    readonly property bool allModels: !!session.value("prefs", "showAllModels")
    readonly property var models: modelsFor(agent)

    spacing: Skin.space.xl

    function status(card) {
        return card?.requiresLinuxSandbox ? labels.prefAgentLinuxSandbox
            : card?.probeFailed ? labels.prefAgentProbeFailed
            : card?.available ? labels.prefReady : card?.installed ? labels.prefNeedsLogin
            : labels.prefNotInstalled
    }

    // Удаление программы сохраняет каталог для старых чатов и повторной установки.
    // Обзор и вкладка моделей не должны выдавать этот справочник за доступные модели.
    function modelsFor(card) {
        if (card?.installed === false && !card.available) {
            return []
        }

        return (card?.models || []).filter(m => !m.hidden && !m.nonChat && (!m.extra || allModels))
    }

    function choose(id) {
        pane.target = ""
        pane.provider = id
        pane.message = ""
    }

    function openConnection(card) {
        connection.start(card)
    }

    ProviderConnection {
        id: connection
        pane: view.pane
    }
    SettingsResource {
        id: catalog
        pane: view.pane
        resource: "providers"
        loadingText: view.labels.prefAgentCatalogLoading
    }
    ProgressTrack {
        objectName: "agentCatalogProgress"
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        visible: catalog.loading && !catalog.ready
        description: catalog.loadingText
        indeterminate: true
        value: 0
    }
    SettingsHint {
        visible: catalog.ready && !view.cards.length
        text: view.labels.prefNoAgents
    }
    DeskButton {
        visible: catalog.ready && !view.cards.length && !catalog.problem
        enabled: !catalog.loading
        symbol: "refresh"
        text: view.labels.prefRefresh
        onClicked: catalog.refresh()
    }
    Loader {
        active: view.tab === 0 && !!view.agent
        visible: active
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        sourceComponent: AgentOverview {
            agents: view
            providers: catalog
        }
    }
    Loader {
        active: view.tab !== 0 && view.tab !== 3 && !!view.agent
        visible: active
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        sourceComponent: AgentPicker {
            agents: view
        }
    }
    SettingsRows {
        pane: view.pane
    }
    Loader {
        active: view.tab === 1 && !!view.agent && !view.agent.connection
        visible: active
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        sourceComponent: AccessProfiles {
            pane: view.pane
            agent: view.agent
        }
    }
    DeskButton {
        visible: view.tab === 1 && !!view.agent?.connection
        enabled: !view.pane.busy
        text: view.agent?.available ? view.labels.prefAccess : view.labels.prefAgentInstall
        symbol: view.agent?.available ? "key" : "download"
        onClicked: view.openConnection(view.agent)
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
            onConnectService: view.openConnection(view.agent)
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
