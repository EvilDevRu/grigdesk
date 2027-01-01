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
    readonly property var actions: pane.actions
    readonly property var summary: profiles.page.info
    // Только явные ключи адаптера обозначают строки интерфейса.
    // Подписи старых серверов и пользовательские данные остаются без изменений.
    readonly property var methods: (summary?.methods || []).map(entry => Object.assign({}, entry, {
        label: (entry.labelKey && labels[entry.labelKey]) || entry.label,
        limitation: (entry.limitationKey && labels[entry.limitationKey]) || entry.limitation
    }))
    readonly property string provider: agent?.id || ""
    readonly property bool supported: !!agent?.accessProfiles.supported
    readonly property bool checking: profiles.loading || pane.session.loading("providers")
    readonly property bool checkFailed: !!profiles.problem || !!pane.session.problem("providers")
    readonly property bool compact: width < Skin.limits.panel
    readonly property string pending: actions.unresolved[pane.desk.port + "/" + provider] || ""
    readonly property bool enabledHere: pane.desk.localMode && profiles.ready && !profiles.problem
        && !profiles.loading && !pending
    readonly property bool switching: enabledHere && !!summary?.switchAllowed

    spacing: Skin.space.xl

    function method(id) {
        return methods.find(entry => entry.id === id)
    }

    // Сервис сам сбрасывает каталог при смене доступа. Обычная сверка читает
    // актуальные карточки и не запускает заново все CLI при смене имени.
    function refresh() {
        profiles.refresh()
        pane.desk.settingsUpdated("access")
        pane.session.syncProviders()
    }

    // Переключение использует ревизию всего списка, удаление — строки.
    // После отказа заново сверяем данные, не повторяя само действие.
    function request(profile, activate) {
        const verb = activate ? labels.prefProfileChoose : labels.prefProfileDelete
        const hint = activate ? labels.prefProfileActivateHint : labels.prefProfileDeleteHint
        const operation = {
            resource: "access",
            id: provider,
            action: activate ? "activate" : "delete",
            target: profile.id,
            revision: activate ? summary.revision : profile.revision
        }
        actions.ask(verb + " · " + profile.name, hint, verb, () => {
            actions.run(operation, reply => view.refresh())
        })
    }

    // Состояние неизвестной записи запрашиваем по идентификатору, который
    // не содержит ни введённых данных, ни ключа пользователя.
    function resolve() {
        if (!pending) {
            profiles.refresh()
            return
        }
        const query = {
            resource: "access",
            id: provider,
            action: "resolve",
            target: pending
        }
        actions.run(query, reply => {
            if (!reply.error) {
                refresh()
                if (reply.info) {
                    wizard.resume(reply.info)
                }
            }
        })
    }

    SettingsResource {
        id: profiles
        pane: view.pane
        resource: "access"
        entity: view.provider
        requested: view.supported
    }
    SettingsHint {
        visible: !!view.agent?.quotaLogin
        text: view.labels.prefQuotaHint.replace("{provider}", view.agent?.quotaLogin || "")
    }
    DeskButton {
        objectName: "settingsQuotaLogin"
        visible: !!view.agent?.quotaLogin
        enabled: view.pane.desk.localMode && !view.pane.busy && !view.pane.desk.usageFeed.busy
        Layout.maximumWidth: view.width
        text: view.labels.prefProfileLogin + " · " + (view.agent?.quotaLogin || "")
        symbol: "key"
        primary: true
        onClicked: quota.start(view.provider, view.agent.quotaLogin)
    }
    QuotaLogin {
        id: quota
        pane: view.pane
    }
    SettingsHint {
        visible: !view.supported && !view.agent?.quotaLogin || !!view.pending
        text: view.pending ? view.labels.settingsUnknown : view.labels.prefProfileMissing
        ink: view.pending ? Skin.colors.pending : Skin.colors.accent
    }
    GridLayout {
        visible: view.supported
        Layout.fillWidth: true
        rowSpacing: Skin.space.md
        columns: view.compact ? 1 : 2
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: view.labels.prefProfileList
                + (profiles.loading && profiles.ready ? " · " + view.labels.loading : "")
            font.pixelSize: Skin.text.panelTitle
            font.weight: Skin.text.strong
            wrapMode: Text.Wrap
        }
        RowLayout {
            spacing: Skin.space.md
            DeskButton {
                objectName: "settingsRefreshProfiles"
                symbol: "refresh"
                description: view.labels.prefRefresh
                flatStyle: true
                enabled: !profiles.loading
                onClicked: view.resolve()
            }
            DeskButton {
                objectName: "settingsAddProfile"
                symbol: "plus"
                text: view.labels.prefProfileNew
                primary: true
                enabled: view.enabledHere && view.methods.length > 0
                onClicked: wizard.start("begin")
            }
        }
    }
    Caption {
        visible: profiles.ready && view.supported
        Layout.fillWidth: true
        color: Skin.colors.muted
        wrapMode: Text.Wrap
        text: view.labels.prefProfileImpact.replace("{name}", () => view.agent?.name || view.provider)
    }
    SettingsHint {
        visible: profiles.ready && !view.summary?.profiles.length
        text: view.labels.prefProfileNoItems
        subtle: true
    }
    SettingsCard {
        visible: view.supported && !!view.summary?.profiles.length
        inset: view.compact ? Skin.space.md : Skin.space.xl
        spacing: Skin.space.settingsInset

        Repeater {
            model: view.summary?.profiles || []
            ColumnLayout {
                id: item
                required property var modelData
                required property int index
                readonly property bool current: view.summary?.activeProfileId === modelData.id
                readonly property var method: view.method(modelData.methodId)
                readonly property bool ready: modelData.authState === "ready"
                // Выбранный профиль остаётся защищён от удаления даже после удаления CLI.
                // Зелёная отметка означает, что этим доступом уже можно воспользоваться.
                readonly property bool active: current && ready && !!view.agent.available
                    && !profiles.loading && !view.checkFailed

                Layout.fillWidth: true
                Layout.minimumWidth: 0
                spacing: Skin.space.settingsInset
                Separator {
                    Layout.fillWidth: true
                    visible: item.index > 0
                    color: Skin.colors.settingsDivider
                }
                GridLayout {
                    columns: view.compact ? 1 : 2
                    columnSpacing: Skin.space.xl
                    rowSpacing: Skin.space.md
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    Layout.minimumHeight: Skin.sizes.settingsLine
                    RowLayout {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        spacing: Skin.space.lg
                        Dot {
                            implicitWidth: Skin.sizes.navigation
                            color: item.current ? Skin.colors.active : Skin.colors.hover
                            Caption {
                                anchors.centerIn: parent
                                text: item.modelData.name.slice(0, 1).toUpperCase()
                                color: item.current ? Skin.colors.accent : Skin.colors.soft
                                font.weight: Skin.text.strong
                                font.pixelSize: Skin.text.brand
                            }
                        }
                        ColumnLayout {
                            Layout.fillWidth: true
                            Layout.minimumWidth: 0
                            spacing: Skin.space.xs
                            RowLayout {
                                Layout.fillWidth: true
                                spacing: Skin.space.sm
                                Caption {
                                    Layout.minimumWidth: 0
                                    Layout.fillWidth: view.compact
                                    text: item.modelData.name
                                    font.weight: Skin.text.strong
                                    font.pixelSize: Skin.text.brand
                                    wrapMode: Text.Wrap
                                }
                                Glyph {
                                    visible: item.active
                                    name: "check"
                                    ink: Skin.colors.ok
                                }
                                Caption {
                                    objectName: "profileStatus-" + item.modelData.id
                                    visible: item.current
                                    text: item.active ? view.labels.prefProfileActive
                                        : view.checking ? view.labels.prefProfileChecking
                                        : view.checkFailed ? view.labels.prefProfileUnknown
                                        : view.agent.probeFailed ? view.labels.prefAgentProbeFailed
                                        : view.agent.installed ? view.labels.prefNeedsLogin
                                        : view.labels.prefNotInstalled
                                    color: item.active ? Skin.colors.ok : Skin.colors.pending
                                }
                                Item { Layout.fillWidth: true }
                            }
                            Caption {
                                Layout.fillWidth: true
                                text: [item.method?.label || item.modelData.methodId,
                                    item.ready || item.current ? "" : view.labels.prefNeedsLogin]
                                    .filter(Boolean).join("  ·  ")
                                color: item.ready ? Skin.colors.muted : Skin.colors.pending
                                wrapMode: Text.Wrap
                            }
                        }
                    }
                    RowLayout {
                        Layout.fillWidth: view.compact
                        spacing: Skin.space.xs
                        DeskButton {
                            objectName: "activate-" + item.modelData.id
                            visible: !item.current
                            enabled: item.ready && view.switching
                            text: view.labels.prefProfileChoose
                            onClicked: view.request(item.modelData, true)
                        }
                        Item { Layout.fillWidth: view.compact }
                        DeskButton {
                            objectName: "signIn-" + item.modelData.id
                            enabled: view.enabledHere && !!item.method
                            flatStyle: true
                            symbol: "refresh"
                            description: view.labels.prefProfileLogin
                            onClicked: wizard.start("begin", item.modelData)
                        }
                        DeskButton {
                            objectName: "rename-" + item.modelData.id
                            enabled: view.enabledHere
                            flatStyle: true
                            symbol: "edit"
                            description: view.labels.rename
                            onClicked: wizard.start("rename", item.modelData)
                        }
                        DeskButton {
                            objectName: "delete-" + item.modelData.id
                            enabled: view.enabledHere && !item.current
                            flatStyle: true
                            symbol: "trash"
                            description: view.labels.prefProfileDelete
                            onClicked: view.request(item.modelData, false)
                        }
                    }
                }
            }
        }
    }
    SettingsHint {
        visible: view.supported && profiles.ready
        title: view.labels.prefProfileImmediate
        text: !view.pane.desk.localMode ? view.labels.settingsDemoOnly : !view.summary?.switchAllowed
            ? view.labels.prefProfileLocked : view.labels.prefProfileSeparate
    }
    DeskButton {
        text: view.labels.usageTitle + "   ›"
        flatStyle: true
        ink: Skin.colors.accent
        Layout.maximumWidth: view.width
        onClicked: view.pane.go("agents", 3)
    }

    AccessWizard {
        id: wizard
        pane: view.pane
        profiles: view
        onChanged: view.refresh()
    }
}
