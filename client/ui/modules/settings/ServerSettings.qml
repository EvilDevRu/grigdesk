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
    readonly property string section: pane.section
    readonly property int tab: pane.tab
    readonly property var modules: ({
        automation: {4: ["analysis", "shelf", "inbox"]},
        integrations: {1: ["github"], 2: ["telegram"], 3: ["ssh"], 4: ["db"]},
        tools: {1: ["docker"], 2: ["code"], 3: ["showcase"]},
        speech: {1: ["video"]},
        agents: {3: ["usage-forecast"]}
    })
    readonly property var connected: modules[section]?.[tab] || []
    readonly property var resources: {
        const ids = pane.fields.map(item => item.resource)
        if (connected.length) {
            ids.push("plugins")
        }
        return ids.filter((id, i) => ids.indexOf(id) === i)
    }

    readonly property string channel: section === "integrations" && (tab === 1 || tab === 2)
        ? connected[0] || "" : ""
    readonly property string panel: section === "integrations" && tab >= 3
        ? connected[0] || "" : section === "tools" && tab === 2 ? "editor" : ""
    readonly property var destination: panel
        ? pane.nav.allRight.concat(pane.nav.allLeft).find(entry => entry.id === panel) : null

    spacing: Skin.space.lg

    // Форма подключения принадлежит соответствующей панели. Открываем её
    // в текущем клиенте, не скрывая несохранённые изменения и не закрывая
    // уже открытый инструмент повторным выбором.
    function openPanel() {
        if (session.dirty) {
            pane.message = labels.prefLeaveDraft
            return
        }
        const item = destination
        if (!item) {
            return
        }
        pane.close()
        if (item.group !== "dock" || pane.nav.tool !== item.id) {
            pane.nav.choose(item)
        } else {
            pane.desk.focusMode = false
        }
    }

    Repeater {
        model: view.resources
        SettingsResource {
            required property string modelData
            pane: view.pane
            resource: modelData
        }
    }
    Caption {
        visible: view.section === "automation" && view.tab === 0
        Layout.fillWidth: true
        text: view.labels.prefLaunchHint
        color: Skin.colors.muted
        wrapMode: Text.Wrap
    }
    ColumnLayout {
        visible: view.pane.fields.length > 0
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        spacing: 0
        Repeater {
            model: view.pane.fields
            SettingRow {
                required property var modelData
                field: modelData
                pane: view.pane
            }
        }
    }
    Loader {
        active: view.section === "agents"
        visible: active
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        sourceComponent: AgentSettings { pane: view.pane }
    }
    Loader {
        active: view.section === "connection"
        visible: active
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        sourceComponent: ConnectionSettings { pane: view.pane }
    }
    Loader {
        active: view.section === "automation" && view.tab === 0 && view.session.ready("prefs")
        visible: active
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        sourceComponent: PipelinePreview { pane: view.pane }
    }
    Loader {
        active: view.section === "system"
        visible: active
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        sourceComponent: SystemSettings { pane: view.pane }
    }
    Loader {
        active: view.section === "plugins"
        visible: active
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        sourceComponent: PluginSettings { pane: view.pane }
    }
    Loader {
        active: view.section === "integrations" && view.tab === 0 && view.session.ready("trackers")
        visible: active
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        sourceComponent: TrackerSettings { pane: view.pane }
    }
    Loader {
        active: view.section === "tools" && view.tab === 0
        visible: active
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        sourceComponent: BrowserSettings { pane: view.pane }
    }
    Repeater {
        model: view.connected
        Loader {
            id: module
            required property string modelData
            readonly property var card: view.session.page("plugins").items?.find(
                item => item.id === modelData)
            active: view.session.ready("plugins")
            visible: active
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            sourceComponent: card ? pluginFields : missing
            Component {
                id: pluginFields
                PluginFields {
                    pane: view.pane
                    card: module.card
                }
            }
            Component {
                id: missing
                SettingsHint {
                    visible: view.section !== "agents"
                    text: view.labels.prefMissing
                }
            }
        }
    }
    Loader {
        active: !!view.channel
        visible: active
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        sourceComponent: ChannelSettings {
            pane: view.pane
            service: view.channel
        }
    }
    DeskButton {
        objectName: "settingsOpenPanel"
        visible: !!view.destination
        Layout.maximumWidth: view.width
        text: view.panel === "db" ? view.labels.prefOpenDb
            : view.panel === "ssh" ? view.labels.prefOpenProfiles : view.labels.prefOpenEditor
        symbol: "right"
        onClicked: view.openPanel()
    }
    SettingsCard {
        id: speechStatus
        readonly property var speech: view.session.page("speech").info
        visible: view.section === "speech" && view.tab === 2 && !!speech
        SettingsDetail {
            title: view.labels.prefLocalSpeech
            value: speechStatus.speech?.ready ? view.labels.prefReady : view.labels.prefNotInstalled
        }
        SettingsDetail {
            title: view.labels.prefCuda
            value: speechStatus.speech?.cuda || "—"
        }
    }
}
