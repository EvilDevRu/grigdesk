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
    readonly property var job: jobs.page.info?.job
    readonly property string status: job?.status || ""
    readonly property bool preparing: ["running", "applying"].includes(status)
    readonly property bool pending: ["running", "ready", "awaiting_restart"].includes(status)
    readonly property bool unsupported: !!jobs.page.info?.recoveryError?.unsupported
    readonly property bool recovery: status === "recovery_required"
        || (!unsupported && !!jobs.page.info?.recoveryError)
    readonly property bool available: jobs.ready && !jobs.problem && !jobs.loading && !recovery
        && !unsupported && !pane.busy && !pending && !preparing
    readonly property bool dirty: session.edits.some(item => item.resource === "plugins")
    readonly property bool reviewable: status === "ready" && !!job?.reviewToken && !recovery && !unsupported
    readonly property bool failed: ["failed", "interrupted"].includes(status)
    readonly property bool shown: preparing || pending || recovery || failed || status === "done" && followed
    property bool followed: false

    spacing: Skin.space.md
    visible: jobs.visible || shown || unsupported
    Layout.fillWidth: true
    Layout.minimumWidth: 0

    // Подготовка меняет состояние сервера вне общего черновика. Не подменяем
    // схему плагина, пока по ней остались неподтверждённые правки.
    function start(card = null, update = false) {
        if (dirty) {
            pane.message = labels.prefGitDraft
            return
        }
        chooser.start(card, update)
    }

    // В ответе остаются только проверенные данные задания. После установки
    // получают новые данные и окно настройки, и меню основного приложения.
    function accepted(reply) {
        if (reply.error) {
            jobs.refresh()
            return
        }
        followed = true
        session.pages = Object.assign({}, session.pages, {packages: reply})
    }

    // Обновляем список и меню один раз за сеанс настроек для завершённого
    // задания, в том числе если оно завершилось, пока раздел был выгружен.
    function refreshPlugins() {
        if (status === "done" && pane.visible && job.id !== session.refreshedPackage) {
            session.refreshedPackage = job.id
            session.load("plugins", "", true)
            pane.desk.settingsUpdated("plugins")
        }
    }

    // Предупреждения, состав пакета и список затронутых файлов принадлежат
    // именно этой версии. В окне подтверждения длинный текст прокручивается.
    function describe(data) {
        const parts = [labels.prefGitTrust, data.source.url, data.id + " · " + data.version,
            data.target.sha, data.description]
        if (data.hasServer) {
            parts.push(labels.prefGitServer)
        }
        if (data.hasWeb) {
            parts.push(labels.prefGitWeb)
        }
        if (data.replaces.kind === "unmanaged") {
            parts.push(labels.prefGitUnmanaged)
        } else if (data.replaces.kind === "managed") {
            parts.push(labels.prefGitReplaces.replace("{version}", data.replaces.version))
            if (data.replaces.sourceChanged) {
                parts.push(labels.prefGitChanged)
            }
        }
        parts.push(...(data.warnings || []))
        const changes = data.changes
        if (changes?.sensitive?.length) {
            parts.push(labels.prefGitSensitive + "\n" + changes.sensitive.join("\n"))
        }
        if (changes?.commits?.length) {
            parts.push(labels.prefGitHistory + "\n" + changes.commits.map(item => item.subject).join("\n"))
        }
        if (changes?.files?.length) {
            const files = changes.files.map(item => item.status + "  " + item.path)
            parts.push(labels.prefGitFiles + "\n" + files.join("\n"))
        }
        if (changes?.truncated) {
            parts.push(labels.prefGitTruncated)
        }
        return parts.filter(Boolean).join("\n\n")
    }

    // Захватываем номер и подтверждение до показа диалога. Сменившееся
    // задание не может получить согласие, данное предыдущему.
    function review() {
        if (dirty) {
            pane.message = labels.prefGitDraft
            return
        }
        const target = job.id
        const input = {token: job.reviewToken}
        const verb = job.kind === "update" ? labels.prefAgentUpdate : labels.prefAgentInstall
        pane.actions.ask(verb + " · " + job.preview.name, describe(job.preview), verb, () => {
            pane.actions.run({resource: "packages", action: "apply", target, input}, view.accepted)
        })
    }

    // Отмена относится к конкретному заданию и подтверждается отдельно.
    // Переход на другую страницу или закрытие окна установку не отменяют.
    function abort() {
        const target = job.id
        pane.actions.ask(labels.prefGitCancel, labels.prefGitCancelHint, labels.prefGitCancel, () => {
            pane.actions.run({resource: "packages", action: "cancel", target}, view.accepted)
        })
    }

    // После возврата из другого раздела у сервера уже может быть новое
    // задание. На время проверки блокируем повторное начало установки.
    Component.onCompleted: {
        if (pane.desk.localMode) {
            jobs.refresh()
            Qt.callLater(refreshPlugins)
        }
    }

    onStatusChanged: {
        if (preparing || pending) {
            followed = true
        }
    }
    onJobChanged: Qt.callLater(refreshPlugins)

    SettingsResource {
        id: jobs
        pane: view.pane
        resource: "packages"
        requested: view.pane.desk.localMode
    }
    Timer {
        interval: 1500
        repeat: true
        running: view.pane.visible && view.preparing && !jobs.problem
        onTriggered: {
            if (!jobs.loading && !view.pane.busy && !view.pane.actions.opened) {
                jobs.refresh()
            }
        }
    }
    SettingsHint {
        visible: view.unsupported && !view.recovery
        text: view.labels.prefGitPlatform
    }
    SettingsHint {
        visible: view.shown && (!view.unsupported || view.recovery)
        symbol: "puzzle"
        title: view.recovery ? view.labels.prefRecoveryRequired
            : view.status === "ready" ? view.labels.prefGitReady
            : view.status === "awaiting_restart" ? view.labels.prefPluginRestart
            : view.failed ? view.labels.prefAgentInstallFailed
            : view.preparing ? view.labels.prefGitWait : view.labels.prefGitDone
        text: [view.job?.preview?.name || view.job?.pluginId, view.job?.preview?.version,
            view.preparing && view.job?.percent != null ? view.job.percent + "%" : "",
            view.status === "ready" && !view.reviewable ? view.labels.prefGitUnavailable : "",
            view.failed ? view.labels[view.job?.error?.code] || view.labels.invalid : ""]
            .filter(Boolean).join(" · ")
        ink: view.failed || view.recovery ? Skin.colors.warn
            : view.status === "done" ? Skin.colors.ok : Skin.colors.accent
    }
    GridLayout {
        visible: view.pending && !view.recovery && !view.unsupported
        columns: view.width < Skin.limits.boardCompact ? 1 : 2
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        rowSpacing: Skin.space.md
        columnSpacing: Skin.space.md
        DeskButton {
            objectName: "packageReview"
            visible: view.reviewable
            primary: true
            text: view.labels.prefGitReview
            enabled: !jobs.loading && !jobs.problem
            onClicked: view.review()
        }
        DeskButton {
            objectName: "packageCancel"
            text: view.labels.prefGitCancel
            flatStyle: true
            enabled: !jobs.loading && !jobs.problem
            onClicked: view.abort()
        }
    }
    PluginSource {
        id: chooser
        pane: view.pane
        onPrepared: reply => view.accepted(reply)
    }
}
