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
    readonly property var version: status.page.info
    readonly property bool installerOnly: !!version?.installerOnly
    readonly property var stats: processes.page.info
    readonly property var vpn: session.page("vpn").info
    readonly property var logging: session.page("logging").info
    readonly property int tab: pane.tab

    spacing: Skin.space.panel

    // Результат проверки привязан к показанной машине, доступен сразу
    // и не запускает установку или перезапуск запущенного сервера.
    function check() {
        pane.actions.run({resource: "version", action: "check"}, reply => {
            if (!reply.error) {
                session.pages = Object.assign({}, session.pages, {version: reply})
            }
        })
    }

    SettingsHint {
        visible: view.tab === 0 && !!view.vpn?.restart
        text: view.labels.prefRestart
        ink: Skin.colors.pending
    }
    SettingsDetail {
        visible: view.tab === 0 && !!view.vpn?.active
        title: view.labels.prefCurrent
        value: view.vpn?.active?.requireVpn ? view.labels.prefVpn : view.labels.prefDisabled
    }
    DeskButton {
        visible: view.tab === 1
        text: view.labels.prefDirect + "    ›"
        flatStyle: true
        ink: Skin.colors.accent
        enabled: !view.pane.busy
        onClicked: view.pane.go("connection", 2)
    }
    SettingsResource {
        id: status
        pane: view.pane
        requested: view.tab === 2
        resource: "version"
    }
    SettingsCard {
        visible: view.tab === 2 && status.ready
        SettingsDetail {
            title: view.labels.prefServerVersion
            value: view.version?.running.productVersion || "—"
        }
        SettingsHint {
            visible: view.installerOnly
            text: view.labels.prefInstallerUpdate
        }
        SettingsDetail {
            visible: !view.installerOnly
            title: view.labels.prefLatest
            value: view.version?.latest?.version || "—"
            ink: view.version?.updateAvailable ? Skin.colors.ok : Skin.colors.ink
        }
        SettingsDetail {
            visible: !view.installerOnly && !!view.version?.checkedAt
            title: view.labels.prefChecked
            value: view.version?.checkedAt ? new Date(view.version.checkedAt).toLocaleString() : ""
        }
        SettingsHint {
            visible: !view.installerOnly && (!!view.version?.checkError || !!view.version?.updateAvailable)
            text: view.version?.checkError ? view.labels.prefCheckFailed : view.labels.prefNewVersion
            ink: view.version?.checkError ? Skin.colors.warn : Skin.colors.ok
            subtle: true
        }
        DeskButton {
            objectName: "settingsVersion"
            visible: !view.installerOnly
            Layout.maximumWidth: view.width - Skin.space.gutter
            text: view.labels.prefCheck
            symbol: "refresh"
            enabled: view.pane.desk.localMode && !view.pane.busy
            onClicked: view.check()
        }
    }
    SettingsResource {
        id: processes
        pane: view.pane
        requested: view.tab === 3
        resource: "processes"
    }
    SettingsCard {
        visible: view.tab === 3 && processes.ready
        RowLayout {
            Layout.fillWidth: true
            Caption {
                Layout.fillWidth: true
                text: view.labels.prefLive + "  ·  " + (view.stats?.live || 0)
                font.weight: Skin.text.strong
                font.pixelSize: Skin.text.brand
            }
            DeskButton {
                symbol: "refresh"
                description: view.labels.prefRefresh
                flatStyle: true
                enabled: !processes.loading
                onClicked: processes.refresh()
            }
        }
        SettingsDetail {
            title: view.labels.prefSessionLimit
            value: String(view.stats?.maxSessions || "—")
        }
        Caption {
            Layout.fillWidth: true
            visible: !view.stats?.sessions?.length
            text: view.labels.prefNoProcesses
            color: Skin.colors.muted
        }
        Repeater {
            model: view.stats?.sessions || []
            SettingsDetail {
                required property var modelData
                readonly property bool working: modelData.busy || modelData.running
                title: [modelData.executor, modelData.model].filter(Boolean).join(" · ") || "—"
                value: working ? view.labels.prefSessionActive : view.labels.prefSessionIdle
                ink: working ? Skin.colors.ok : Skin.colors.muted
            }
        }
    }
    SettingsDetail {
        visible: view.tab === 4 && !!view.logging
        title: view.labels.prefCurrent
        value: view.pane.book.display(view.pane.book.field("level", "logging"), view.logging?.effective)
    }
}
