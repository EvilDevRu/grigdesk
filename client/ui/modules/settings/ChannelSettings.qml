pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: view
    required property var pane
    required property string service

    readonly property var labels: pane.labels
    readonly property bool github: service === "github"
    readonly property bool active: !!pane.session.page("plugins").values?.[service + "/enabled"]
    readonly property bool connected: active && pane.desk.localMode
    readonly property var info: status.page.info
    readonly property bool configured: !!info?.configured || !!info?.cleanup
    readonly property bool changing: ["connecting", "disconnecting", "switching"].includes(info?.state)
    readonly property bool ready: status.ready && !status.problem && !status.loading && !changing
        && !pane.session.edit("plugins", service + "/enabled")
    readonly property string name: labels[service]

    spacing: Skin.space.lg
    Layout.fillWidth: true
    Layout.minimumWidth: 0

    // Публичные данные перечитываются после каждой команды. Номер учётной
    // записи фиксируется перед подтверждением отключения конкретного сервиса.
    function request(operation) {
        const query = {
            resource: service,
            action: operation,
            target: info.account
        }
        const send = () => pane.actions.run(query, () => status.refresh())
        if (operation === "disconnect") {
            pane.actions.ask(labels.prefChannelDisconnect + " · " + (info.name || name),
                labels.prefChannelDisconnectHint, labels.prefChannelDisconnect, send)
        } else {
            send()
        }
    }

    SettingsHint {
        visible: view.pane.session.ready("plugins") && !view.connected
        text: !view.pane.desk.localMode ? view.labels.settingsDemoOnly : view.labels.prefChannelDisabled
        subtle: true
    }
    SettingsResource {
        id: status
        pane: view.pane
        resource: view.service
        requested: view.connected
    }
    SettingsCard {
        visible: view.connected && status.ready
        spacing: Skin.space.lg
        RowLayout {
            Layout.fillWidth: true
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                font.pixelSize: Skin.text.brand
                font.weight: Skin.text.strong
                wrapMode: Text.Wrap
                text: view.info?.name || view.name
            }
            DeskButton {
                objectName: "channelRefresh"
                description: view.labels.prefRefresh
                symbol: "refresh"
                flatStyle: true
                enabled: !status.loading
                onClicked: status.refresh()
            }
        }
        SettingsDetail {
            title: view.labels.prefStatus
            value: view.changing ? view.labels.prefBusy : view.info?.state === "degraded"
                ? view.labels.prefChannelIssue : view.info?.state === "connected" ? view.labels.onlineState
                : view.labels.prefChannelOff
            ink: view.info?.state === "connected" ? Skin.colors.ok : Skin.colors.muted
        }
        SettingsHint {
            visible: !!text
            text: view.info?.cleanup ? view.labels.prefGithubCleanup
                : view.info?.conflict ? view.labels.prefTelegramConflict
                : view.info?.problem ? view.labels[view.info.problem]
                : view.changing ? view.labels.prefChannelWaiting : ""
            ink: Skin.colors.pending
        }
        GridLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            columns: view.width < Skin.limits.boardCompact ? 1 : 2
            columnSpacing: Skin.space.md
            rowSpacing: Skin.space.md
            DeskButton {
                objectName: "channelConnect"
                visible: !view.configured
                primary: true
                enabled: view.ready && view.info?.problem !== "githubCallback"
                text: view.labels.prefChannelConnect + " " + view.name
                onClicked: login.open()
            }
            DeskButton {
                objectName: "channelCheck"
                visible: view.configured && !view.info?.cleanup
                enabled: view.ready && !!view.info?.account
                text: view.labels.prefChannelTest
                onClicked: view.request("recheck")
            }
            DeskButton {
                objectName: "channelDisconnect"
                visible: view.configured
                enabled: view.ready && !!view.info?.account
                text: view.labels.prefChannelDisconnect
                flatStyle: true
                onClicked: view.request("disconnect")
            }
        }
        Caption {
            Layout.fillWidth: true
            wrapMode: Text.Wrap
            text: view.labels.prefImmediate
            color: Skin.colors.muted
        }
    }
    SettingsDialog {
        id: login
        pane: view.pane
        title: view.labels.prefChannelConnect + " " + view.name
        verb: view.labels.prefChannelConnect
        readonly property var identifier: /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/
        readonly property bool ownerValid: identifier.test(owner.text.trim())
        readonly property bool repoValid: identifier.test(repo.text.trim())
        allowed: !!token.text.trim() && (!view.github || ownerValid && repoValid)
        onDismiss: close()
        onClosed: {
            token.clear()
            owner.clear()
            repo.clear()
        }
        onProceed: {
            const input = {token: token.text}
            if (view.github) {
                input.owner = owner.text.trim()
                input.repo = repo.text.trim()
            }
            token.clear()
            const query = {
                resource: view.service,
                action: "connect",
                input
            }
            actions.run(query, reply => {
                if (!reply.error || reply.unknown || reply.error === "settingsConflict") {
                    login.close()
                    status.refresh()
                    if (reply.error) {
                        const key = reply.unknown ? "settingsUnknown" : reply.error
                        view.pane.message = view.labels[key] || view.labels.invalid
                    }
                }
            })
        }

        body: [
            Caption {
                Layout.fillWidth: true
                wrapMode: Text.Wrap
                text: view.github ? view.labels.prefGithubHelp : view.labels.prefTelegramHelp
            },
            Search {
                id: owner
                objectName: "channelOwner"
                visible: view.github
                Layout.fillWidth: true
                searchIcon: false
                clearLabel: view.labels.clear
                maximumLength: 128
                invalid: !!text.trim() && !login.ownerValid
                placeholderText: view.labels.prefGithubOwner
            },
            Search {
                id: repo
                objectName: "channelRepo"
                visible: view.github
                Layout.fillWidth: true
                searchIcon: false
                clearLabel: view.labels.clear
                maximumLength: 128
                invalid: !!text.trim() && !login.repoValid
                placeholderText: view.labels.prefGithubRepo
            },
            SettingsHint {
                objectName: "channelGithubInvalid"
                visible: view.github && (owner.invalid || repo.invalid)
                ink: Skin.colors.warn
                text: view.labels.prefGithubInvalid
            },
            SettingsCredential {
                id: token
                objectName: "channelToken"
                Layout.fillWidth: true
                labels: view.labels
                placeholderText: view.github ? view.labels.prefGithubToken : view.labels.prefTelegramToken
            },
            SettingsHint {
                symbol: "lock"
                text: view.labels.prefProfileKeyHint
            }
        ]
    }
}
