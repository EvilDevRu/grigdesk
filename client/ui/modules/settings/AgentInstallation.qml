pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: view

    required property var pane
    required property var agent
    signal connectService()
    readonly property var labels: pane.labels
    readonly property var installer: pane.desk.agentInstaller
    readonly property var current: installer.active || installer.snapshot?.recent?.[agent?.id]
    readonly property var operations: installer.operations(agent)
    readonly property bool ready: installer.available && !!installer.snapshot && !installer.readError

    objectName: "agentInstallationPanel"
    spacing: Skin.space.panel

    function inspectAgent() {
        if (agent && !agent.connection && installer) {
            installer.inspect()
        }
    }

    onAgentChanged: inspectAgent()
    Component.onCompleted: inspectAgent()

    SettingsCard {
        visible: !!view.agent.connection
        SettingsHint { text: view.labels.prefCredentialConnectNote }
        DeskButton {
            enabled: !view.pane.busy
            text: view.agent.available ? view.labels.prefAccess : view.labels.prefAgentInstall
            symbol: view.agent.available ? "key" : "download"
            onClicked: view.connectService()
        }
    }
    SettingsHint {
        visible: !!view.agent.requiresLinuxSandbox
        text: view.labels.prefAgentSandboxHint
    }
    SettingsCard {
        visible: !view.agent.connection && !view.agent.requiresLinuxSandbox
        SettingsHint {
            objectName: "agentProbeHint"
            visible: !!view.agent.probeFailed
            text: view.labels.prefAgentProbeHint
            ink: Skin.colors.warn
        }
        SettingsDetail {
            title: view.labels.prefInstalledVersion
            value: view.agent?.version || view.labels.prefNotInstalled
        }
        SettingsDetail {
            visible: !!view.agent?.latest
            title: view.labels.prefLatest
            value: view.agent?.latest || ""
            ink: view.agent?.updateAvailable ? Skin.colors.pending : Skin.colors.ink
        }
        SettingsHint {
            objectName: "agentSharedUpdate"
            visible: !!text
            text: view.agent?.sharedProviders?.length ? view.installer.sharedUpdate(view.agent) : ""
            subtle: true
        }
        SettingsHint {
            visible: !view.operations.length
            text: view.labels.prefAgentNoInstall
            subtle: true
        }
        GridLayout {
            columns: view.width < Skin.limits.panel ? 1 : 3
            columnSpacing: Skin.space.md
            rowSpacing: Skin.space.md
            Layout.fillWidth: true
            Repeater {
                model: view.operations
                DeskButton {
                    required property var modelData
                    objectName: "agentOperation-" + modelData.id
                    text: modelData.text
                    enabled: view.ready && !view.installer.busy && !view.pane.busy
                    flatStyle: modelData.id === "uninstall"
                    primary: modelData.id === "install" || modelData.id === "update"
                    symbol: primary ? "download" : ""
                    onClicked: view.installer.begin(view.agent, modelData.id)
                }
            }
        }
    }
    RowLayout {
        Layout.fillWidth: true
        visible: !view.agent.connection && (!!view.installer.readError || (view.installer.request === "read" && !view.current))
        Caption {
            Layout.fillWidth: true
            text: view.installer.readError ? view.labels[view.installer.readError] || view.labels.invalid
                : view.labels.loading
            color: view.installer.readError ? Skin.colors.warn : Skin.colors.muted
            wrapMode: Text.Wrap
        }
        DeskButton {
            visible: !!view.installer.readError
            objectName: "retry-installation"
            symbol: "refresh"
            description: view.labels.prefRetry
            enabled: !view.installer.request
            onClicked: view.installer.inspect()
        }
    }
    SettingsHint {
        objectName: "agentOperationStatus"
        visible: !view.agent.connection && !!view.current && !view.installer.readError
        title: view.installer.active ? view.installer.statusText(view.current)
            : view.labels.prefAgentLastOperation
        text: [view.installer.active ? "" : view.installer.statusText(view.current),
            view.current ? view.installer.providerName(view.agent, view.current.providerId) : "",
            view.current?.after, view.labels[view.current?.failure]]
                .filter(Boolean).join(" · ")
        ink: view.installer.active ? Skin.colors.accent : view.current?.status === "succeeded"
            ? Skin.colors.muted : Skin.colors.warn
    }
    SettingsHint {
        visible: !view.agent.connection && !!text && !view.installer.readError
        text: view.installer.warnings(view.current)
        ink: Skin.colors.pending
        symbol: "alert"
    }
}
