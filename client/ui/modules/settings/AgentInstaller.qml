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
    readonly property string verb: agent?.updateViaInstall ? labels.prefAgentUpdate
        : actions.find(item => item.id === operation)?.text || ""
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

    // Сервер разрешает обновлять копию и после установки последней версии.
    // Для кнопки и подготовки плана нужен ещё и признак нового выпуска.
    function operations(card) {
        return actions.filter(item => card?.installation?.[item.capability]
                && (item.id !== "update" || card.updateAvailable))
            .map(item => item.id === "install" && card.updateViaInstall
                ? Object.assign({}, item, {text: labels.prefAgentUpdate}) : item)
    }

    // Для внешней копии с новым выпуском действие ведёт к установке.
    // В обзоре обе операции показываем одной кнопкой «Обновить».
    function canUpdate(card) {
        return available && !!card?.updateAvailable
            && (!!card.installation?.canUpdate || !!card.updateViaInstall)
    }

    function providerName(card, id) {
        return card?.sharedProviders?.find(item => item.id === id)?.name || id
    }

    function sharedUpdate(card) {
        const names = card.sharedProviders.map(item => item.name || item.id)

        return labels.prefAgentSharedUpdate.replace("{providers}", () => names.join(", "))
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
        // Переход на управляемую копию всегда проходит через план установки.
        // Сохраняем настоящее действие до конца опроса и при повторной подготовке.
        if (action === "update" && card?.updateViaInstall) {
            action = "install"
        }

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
            sharedProviders: card.sharedProviders || [],
            updateViaInstall: action === "install" && !!card.updateViaInstall,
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
            // За время проверки сервер мог сменить выпуск или активную копию.
            // При таком расхождении нужно заново открыть карточку с актуальными данными.
            if (agent.updateViaInstall && (reply.info?.targetVersion !== agent.latest
                    || reply.info?.fromVersion !== agent.version
                    || !reply.info?.warnings?.some(item => item.code === "distribution_switch_managed"))) {
                problem = "prefAgentPlanChanged"
                return
            }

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
