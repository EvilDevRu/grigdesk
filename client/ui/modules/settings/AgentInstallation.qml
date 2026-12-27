pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: view

    required property var pane
    required property var agent
    readonly property var labels: pane.labels
    readonly property var installer: pane.desk.agentInstaller
    readonly property var current: installer.active || installer.snapshot?.recent?.[agent?.id]
    readonly property var operations: installer.operations(agent)
    readonly property bool ready: installer.available && !!installer.snapshot && !installer.readError

    spacing: Skin.space.panel

    Component.onCompleted: installer.inspect()

    SettingsCard {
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
        visible: !!view.installer.readError || (view.installer.request === "read" && !view.current)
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
        visible: !!view.current && !view.installer.readError
        title: view.installer.statusText(view.current)
        text: [view.current?.providerId, view.current?.after].filter(Boolean).join(" · ")
        ink: view.installer.active ? Skin.colors.accent : view.current?.status === "succeeded"
            ? Skin.colors.ok : Skin.colors.warn
    }
    SettingsHint {
        visible: !!text && !view.installer.readError
        text: view.installer.warnings(view.current)
        ink: Skin.colors.pending
        symbol: "alert"
    }
}
