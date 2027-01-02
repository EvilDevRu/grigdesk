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
    readonly property var speech: section === "speech" ? session.page("speech").info || ({}) : ({})
    readonly property var drivers: speech.drivers || []
    readonly property int tab: pane.tab
    readonly property var modules: ({
        automation: {4: ["shelf", "inbox"]},
        integrations: {1: ["github"], 2: ["telegram"], 3: ["ssh"], 4: ["db"]},
        tools: {0: ["docker"], 1: ["code"], 2: ["showcase"]},
        speech: {1: ["video"]},
        agents: {3: ["usage-forecast"]}
    })
    readonly property var connected: modules[section]?.[tab] || []

    readonly property string channel: section === "integrations" && (tab === 1 || tab === 2)
        ? connected[0] || "" : ""
    readonly property string panel: section === "integrations" && tab >= 3
        ? connected[0] || "" : section === "tools" && tab === 1 ? "editor" : ""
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

    SettingsRows {
        pane: view.pane
        fields: ["agents", "storage"].includes(view.section) ? [] : pane.fields
    }
    Loader {
        active: view.section === "storage"
        visible: active
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        sourceComponent: StorageSettings { pane: view.pane }
    }
    Caption {
        visible: view.section === "automation" && view.tab === 0
        Layout.fillWidth: true
        text: view.labels.prefLaunchHint
        color: Skin.colors.muted
        wrapMode: Text.Wrap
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
    SettingsResource {
        pane: view.pane
        resource: "plugins"
        requested: view.connected.length > 0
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
                    card: module.card ? view.pane.book.namedPlugin(module.card) : null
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
    SettingsHint {
        visible: !!view.speech.windows && view.tab === 1
        text: view.drivers.length ? view.labels.prefSpeechWindows : view.labels.prefSpeechLegacyWindows
    }
    Loader {
        active: view.section === "speech" && view.tab < 2 && view.drivers.length > 0
        visible: active
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        sourceComponent: SpeechSelection {
            pane: view.pane
            video: view.tab === 1
        }
    }
    Loader {
        active: view.section === "speech" && view.tab === 2 && view.session.ready("speech")
        visible: active
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        sourceComponent: ColumnLayout {
            spacing: Skin.space.lg
            Repeater {
                model: Math.max(1, view.drivers.length)
                SpeechInstallation {
                    required property int index
                    pane: view.pane
                    driver: view.drivers[index] || null
                }
            }
        }
    }
}
