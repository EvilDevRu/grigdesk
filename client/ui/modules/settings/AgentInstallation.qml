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
    readonly property var session: pane.session
    readonly property var meta: agent?.installation
    readonly property var status: jobs.page.info
    readonly property var current: status?.active || status?.recent?.[agent?.id]
    readonly property var operations: [
        ["install", "prefAgentInstall", !!meta?.canInstall],
        ["update", "prefAgentUpdate", !!meta?.canUpdate],
        ["reinstall", "prefAgentReinstall", !!meta?.canReinstall],
        ["uninstall", "prefAgentRemove", !!meta?.canUninstall]
    ].filter(option => option[2])
    readonly property bool inProgress: !!status?.active
    property bool following: false

    spacing: Skin.space.panel

    // Пользователь видит именно команду и список изменений, подготовленные
    // сервером. В вызов старта уходит только выданное сервером подтверждение.
    function describe(info) {
        const parts = [labels.prefAgentInstallNote, labels.prefAgentCommand, info.command]
        if (info.affectedProviderIds?.length) {
            parts.push(labels.prefAgentAffects + " · " + info.affectedProviderIds.join(", "))
        }
        if (info.prefix) {
            parts.push(info.prefix)
        }
        if (info.footprint?.length) {
            parts.push(labels.prefAgentPaths + "\n" + info.footprint.map(entry =>
                entry.action + "  " + entry.path).join("\n"))
        }
        for (const item of info.shellChanges || []) {
            parts.push(labels.prefAgentShell + " · " + item.action + "  " + item.file + "\n" + item.block)
        }
        for (const warning of info.warnings || []) {
            parts.push(warning.message)
        }
        return parts.join("\n\n")
    }

    // Сначала запрашиваем одноразовый план выбранной операции.
    // Запуск возможен только из диалога с командой и предупреждениями этого плана.
    function prepare(option) {
        const verb = labels[option[1]]
        const query = {
            resource: "installation",
            id: agent.id,
            target: option[0],
            protocol: meta.lifecycleProtocol || 0
        }
        const input = {installationId: meta.inventory?.selectedId || ""}
        pane.actions.run(Object.assign({}, query, {action: "prepare", input}), reply => {
            if (reply.error) {
                return
            }
            const prompt = describe(reply.info)
            const token = reply.info.token
            pane.actions.ask(verb + " · " + agent.name, prompt, verb, () => {
                pane.actions.run(Object.assign({}, query, {action: "start", input: {token}}), view.started)
            })
        })
    }

    // Сервер мог завершить короткую установку прямо во время запроса.
    // Такой ответ обновляет каталог без ожидания очередного опроса.
    function started(reply) {
        if (reply.error) {
            jobs.refresh()
            return
        }
        following = true
        session.pages = Object.assign({}, session.pages, {installation: reply})
        if (!reply.info.active) {
            finished()
        }
    }

    function finished() {
        following = false
        pane.desk.settingsUpdated("installation")
        session.load("providers", "", true)
    }

    onInProgressChanged: {
        if (inProgress) {
            following = true
        } else if (following && pane.visible && jobs.ready && !jobs.problem) {
            finished()
        }
    }

    SettingsResource {
        id: jobs
        pane: view.pane
        resource: "installation"
        requested: view.pane.desk.localMode
    }
    Timer {
        interval: 1800
        running: view.pane.visible && view.inProgress && !jobs.loading && !jobs.problem
        onTriggered: jobs.refresh()
    }
    SettingsCard {
        SettingsDetail {
            title: view.labels.prefInstalledVersion
            value: view.agent?.version || view.labels.prefNotInstalled
        }
        SettingsDetail {
            visible: !!view.agent?.latest
            title: view.labels.prefLatest
            value: view.agent?.latest || ""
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
                    objectName: "agentOperation-" + modelData[0]
                    text: view.labels[modelData[1]]
                    enabled: jobs.ready && !jobs.problem && !jobs.loading && !view.inProgress
                        && !view.pane.busy
                    flatStyle: modelData[0] === "uninstall"
                    primary: modelData[0] === "install" || modelData[0] === "update"
                    onClicked: view.prepare(modelData)
                }
            }
        }
    }
    SettingsHint {
        visible: !!view.current
        title: view.inProgress ? view.labels.prefAgentInstallBusy : view.current?.status === "succeeded"
            ? view.labels.prefAgentInstallDone : view.labels.prefAgentInstallFailed
        text: [view.current?.providerId, view.current?.stage, view.current?.after].filter(Boolean).join(" · ")
        ink: view.inProgress ? Skin.colors.accent : view.current?.status === "succeeded"
            ? Skin.colors.ok : Skin.colors.warn
    }
}
