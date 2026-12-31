import QtQuick

QtObject {
    id: flow

    required property var reader
    required property var labels
    required property bool available
    required property bool dialogOpen

    property var agent: null
    property string operation: ""
    property string request: ""
    property var preview: null
    property var snapshot: null
    property string jobId: ""
    property string problem: ""
    property string readError: ""
    property string selectedInstallation: ""
    property bool retryPlan: false
    property bool upToDate: false

    readonly property var active: snapshot?.active
    readonly property bool following: !!active && !readError
    readonly property bool tracking: request === "start" || (!!jobId && active?.id === jobId)
    readonly property bool working: tracking && !readError
    readonly property bool busy: !!request || !!preview || following
    readonly property string name: agent?.name || agent?.id || ""
    readonly property string verb: actions.find(item => item.id === operation)?.text || ""
    readonly property var actions: [
        {
            id: "install",
            text: labels.prefAgentInstall,
            capability: "canInstall"
        },
        {
            id: "update",
            text: labels.prefAgentUpdate,
            capability: "canUpdate"
        },
        {
            id: "reinstall",
            text: labels.prefAgentReinstall,
            capability: "canReinstall"
        },
        {
            id: "uninstall",
            text: labels.prefAgentRemove,
            capability: "canUninstall"
        }
    ]
    readonly property var stages: new Map([
        ["preparing", labels.prefAgentStarting],
        ["backup", labels.prefAgentBackup],
        ["download-install", labels.prefAgentDownloading],
        ["version", labels.prefAgentVerifying],
        ["terminal", labels.prefAgentTerminal],
        ["models", labels.prefAgentModels],
        ["activation", labels.prefAgentActivation],
        ["cleanup", labels.prefAgentCleanup]
    ])

    signal present()
    signal finished(bool ownJob)

    function operations(card) {
        return actions.filter(item => card?.installation?.[item.capability])
    }

    // Уведомление о новой версии и право обновить проверяются отдельно.
    // Ручное обновление на вкладке установки возможно и без уведомления.
    function canUpdate(card) {
        return available && !!card?.updateAvailable && !!card.installation?.canUpdate
    }

    function updateLabel(card) {
        const title = labels.providerUpdateAction.replace("{provider}", () => card.name)
        const change = [card.version, card.latest].filter(Boolean).join(" → ")

        return change ? title + " · " + change : title
    }

    // Сервер возвращает последние операции по исполнителям. При опросе
    // не выдаём результат предыдущего запуска за итог текущего задания.
    function result() {
        const job = snapshot?.recent?.[agent?.id]

        return jobId && job?.id === jobId && job.providerId === agent.id && job.operation === operation
            ? job : null
    }

    // У операции может быть несколько этапов или только итоговый статус.
    // Неизвестный этап новой версии сервера оставляем с общей подписью.
    function statusText(job) {
        if (job?.status === "running") {
            return stages.get(job.stage) || labels.prefAgentInstallBusy
        }
        if (job?.status === "succeeded") {
            if (job.outcome === "updated") {
                return labels.prefAgentUpdated
            }

            return job.outcome === "current" ? labels.prefAgentCurrent : labels.prefAgentInstallDone
        }
        if (job?.status === "needs_attention") {
            return labels.prefRecoveryRequired
        }
        if (job?.status === "interrupted") {
            return labels.prefAgentInterrupted
        }
        if (!job) {
            return labels.prefAgentNoResult
        }

        return labels.prefAgentInstallFailed
    }

    // Успешная смена версии не гарантирует, что терминал и каталог
    // моделей уже готовы. Показываем эти замечания отдельно от результата.
    function warnings(job) {
        const messages = []

        if (job?.warnings?.models) {
            messages.push(labels.prefAgentModelsWarning)
        }
        if (["conflict", "needs_setup"].includes(job?.terminal?.status)) {
            messages.push(labels.prefAgentTerminalWarning)
        }

        return messages.join("\n")
    }

    // Состав строк лимитов или выбор в настройках может измениться до ответа сервера.
    // Закрепляем исполнителя и операцию до закрытия предварительного просмотра.
    function begin(card, action) {
        if (!available || busy || !operations(card).some(item => item.id === action)) {
            return
        }

        if (readError) {
            snapshot = null
        }

        agent = {
            id: card.id,
            name: card.name || card.id,
            color: card.color || "",
            version: card.version || "",
            latest: card.latest || "",
            protocol: card.installation.lifecycleProtocol || 0
        }
        operation = action
        upToDate = false
        jobId = ""
        retryPlan = false
        problem = ""
        readError = ""

        selectedInstallation = action === "install" ? "" : card.installation.inventory?.selectedId || ""
        send("prepare", {installationId: selectedInstallation})
        present()
    }

    // Повтор создаёт новый план и требует нового подтверждения. Неопределённый
    // результат старта сначала сверяется опросом, чтобы не запустить дубликат.
    function retry() {
        if (!available || busy || !(retryPlan || result()?.status === "failed")) {
            return
        }

        if (problem === "prefAgentPlanChanged") {
            selectedInstallation = ""
        }

        problem = ""
        jobId = ""
        retryPlan = false
        send("prepare", {installationId: selectedInstallation})
    }

    // Подтверждение одноразовое. После отправки ни повторный клик,
    // ни потеря ответа не могут автоматически запустить ту же команду.
    function confirm() {
        if (!preview || request || !available) {
            return
        }

        const token = preview.token

        preview = null
        send("start", {token})
    }

    function send(action, input) {
        request = action
        reader.fetch({
            module: "settings",
            kind: "action",
            resource: "installation",
            id: agent.id,
            protocol: agent.protocol,
            target: operation,
            action,
            input
        })
    }

    // До подтверждения закрытие означает отмену. После подтверждения
    // работой владеет сервер, а окно продолжает следить за её результатом.
    function dismiss() {
        if (request === "prepare") {
            reader.reset()
            request = ""
        }

        preview = null
    }

    // При смене подключения даже одинаковый идентификатор исполнителя
    // не разрешает использовать план или результат прежней машины.
    function reset() {
        reader.reset()
        request = ""
        preview = null
        snapshot = null
        agent = null
        operation = ""
        upToDate = false
        jobId = ""
        problem = ""
        readError = ""
        selectedInstallation = ""
        retryPlan = false
    }

    function inspect() {
        if (!available || request || preview) {
            return
        }

        request = "read"
        reader.fetch({
            module: "settings",
            kind: "read",
            resource: "installation"
        })
    }

    /**
     * Первый снимок после старта может уже содержать итог. При смене
     * текущего задания обновляем каталог и продолжаем следить за новым.
     * Ошибка опроса сохраняет последний снимок для ручной перепроверки.
     */
    function received(reply) {
        const step = request

        if (!step) {
            return
        }

        request = ""

        if (step === "read") {
            readError = reply.error || ""

            if (readError) {
                return
            }
        } else if (reply.error) {
            retryPlan = step === "prepare" || step === "start" && !reply.unknown
            problem = reply.unknown && step === "start" ? "prefAgentUnknown"
                : reply.error === "settingsConflict" ? "prefAgentPlanChanged" : reply.error

            if (step === "start" || reply.error === "settingsBusy") {
                inspect()
            }

            return
        }

        if (step === "prepare") {
            // Установленная версия уже актуальна. План, токен и задание
            // в этом случае не создаются, предыдущий результат сохраняется.
            upToDate = operation === "update" && reply.info?.outcome === "current"
            preview = upToDate ? null : reply.info

            return
        }

        const previous = active

        snapshot = reply.info

        if (step === "start") {
            const job = active || snapshot.recent[agent.id]

            jobId = job?.id || ""
        }
        if (step === "start" && !active) {
            finished(true)
        } else if (previous && previous.id !== active?.id) {
            finished(previous.id === jobId)
        }
    }

    property Connections listener: Connections {
        target: flow.reader
        function onReceived(reply) {
            flow.received(reply)
        }
    }
    property Timer poll: Timer {
        interval: 1800
        running: flow.following && !flow.request && !flow.preview && flow.available
        onTriggered: flow.inspect()
    }
}
