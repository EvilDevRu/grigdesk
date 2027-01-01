import QtQuick

// Каталог открываем только по запросу человека. В ходе работы граф
// меняется часто, но токены и время не требуют нового списка моделей.
QtObject {
    id: editor

    required property var feed
    readonly property var node: feed.node
    readonly property var writer: feed.writer
    readonly property var latest: node?.runner?.attempts?.reduce((last, item) =>
        last?.epoch > (item.epoch || 0) ? last : item, null)
    readonly property bool finished: !!feed.card?.terminal || !!feed.owner?.terminal
    readonly property bool closed: finished || !!feed.card?.readOnly || !!feed.owner?.readOnly
    readonly property bool eligible: !closed && node?.kind === "agent" && !!node.stage
    readonly property string stage: eligible ? node.id + "/" + node.stage : ""
    readonly property string stamp: [stage, node?.status, node?.runner?.actual, latest?.id,
        latest?.epoch, feed.card?.live].join("/")
    readonly property bool saving: matches(writer.pending)
    readonly property var uncertain: writer.runnerRetries.find(query => matches(query))
    readonly property bool busy: channel.busy || saving
    readonly property bool restarting: ["pending", "consumed"].includes(options?.receipt?.state)
    readonly property bool outdated: !!options?.actual && node?.status === "run"
        && latest?.epoch > options.actual.run.epoch
    readonly property bool canPick: eligible && feed.canChange && !busy && !!options && !uncertain
        && (!feed.rechecking || !!feed.savedRunner && feed.savedRunner === options.nextId
            && observed === stamp)
        && !outdated && !restarting
        && !["expired", "pipeRunnerChanged", "pipeRunnerUnavailable"].includes(error)
    readonly property bool editable: canPick && catalogReady && !!draft && !!catalog
    readonly property string provider: draft?.parametersFor || ""
    readonly property var catalog: options?.provider === provider ? options : null
    readonly property var base: catalog?.inherited
    readonly property var models: catalogReady && catalog ? catalog.models : []
    readonly property string model: draft?.model ?? base?.model ?? ""
    readonly property var entry: models.find(item => item.id === model || item.aliases?.includes(model))
    readonly property var efforts: entry?.efforts || []
    readonly property bool withSpeed: !!catalog?.withSpeed
    readonly property var speeds: withSpeed ? ["standard"].concat(entry?.id === model
        ? (entry.speedModes || []).filter(mode => mode !== "standard") : []) : []
    readonly property string conflict: catalogReady && catalog ? validate() : ""
    readonly property bool dirty: !!draft && ["primary", "parametersFor", "model", "effort", "speed"]
        .some(field => (draft[field] ?? null) !== (options?.selection?.[field] ?? null))
    readonly property bool restartable: !feed.rechecking && !!options?.actual && node?.status === "run"
        && !!feed.card?.live && !outdated

    property string observed: ""
    property var options: null
    property var confirmed: null
    property var providers: []
    property var draft: null
    property string error: ""
    property string notice: ""
    property bool catalogReady: false

    property RunRead channel: RunRead {
        reader: editor.feed.readers.pipeRunners
        onFinished: (request, result) => editor.acceptRead(request, result)
    }

    onStageChanged: reset()

    function matches(query) {
        return eligible && feed.owns(query) && query.target === node?.id && query.key === node?.stage
            && ["runnerOptions", "runnerSave"].includes(query.kind)
    }

    function cancel() {
        channel.cancel()
        observed = ""
        catalogReady = false
    }

    // Данные снятого этапа не становятся начальными значениями нового.
    // Уже отправленная запись останется у PipelineWriter в окне.
    function reset() {
        cancel()
        options = null
        confirmed = null
        providers = []
        draft = null
        error = ""
        notice = ""
    }

    function request(kind) {
        return Object.assign(feed.address(kind), {
            target: node.id,
            key: node.stage,
            stageLabel: node.label
        })
    }

    // При повторном чтении оставляем несохранённый выбор, но не даём
    // использовать прежний каталог для нового исполнителя.
    function load(force = false, discard = false) {
        if (!eligible || !feed.writable || !force && observed === stamp && (!restarting || channel.busy)) {
            return
        }
        const query = request("runnerOptions")
        if (uncertain) {
            query.change = uncertain.change
        } else if (dirty && !discard) {
            query.provider = provider
            query.draft = draft
        }
        observed = stamp
        catalogReady = false
        error = ""
        notice = ""
        channel.load(query)
    }

    // У каталога кандидата могут быть другие унаследованные значения.
    // В сводке оставляем только подтверждённый выбор его владельца.
    function remember(view) {
        options = view || null
        if (view && view.provider === view.selection.parametersFor) {
            confirmed = view.effective
        }
    }

    // Успех чтения не означает успех предыдущей записи. После обрыва
    // проверяем квитанцию именно того запроса, который был отправлен.
    function acceptRead(query, result) {
        if (!matches(query)) {
            return
        }
        remember(result.settings)
        providers = result.runners || []
        error = result.error || ""
        notice = result.notice || ""
        catalogReady = !error && !!options?.models?.length
        draft = query.draft || options?.selection || null
        if (query.change) {
            if (options && !result.retry) {
                writer.forget(query.change.requestId)
            } else {
                draft = query.change.selection
                error = "pipeRunnerUnknown"
            }
        }
        if (!error && ["failed", "stale"].includes(options?.receipt?.state)) {
            error = "pipeRunnerRestartFailed"
        } else if (restarting) {
            notice = "pipeRunnerRestarting"
        }
    }

    // Независимое наследование не должно молча сбрасывать усилие
    // или ускорение при выборе модели, которая их не принимает.
    function validate() {
        if (!draft || !base) {
            return ""
        }
        const automatic = !model && draft.model === null && draft.effort === null
        if (!entry && !automatic) {
            return "pipeRunnerBadModel"
        }
        if (!automatic && !efforts.includes(draft.effort ?? base.effort)) {
            return "pipeRunnerBadEffort"
        }
        if (draft.speed != null ? !speeds.includes(draft.speed) : base.speedIssue === "invalid_profile") {
            return "pipeRunnerBadSpeed"
        }
        return ""
    }

    // Для другого исполнителя сервер должен прочитать его собственные
    // значения. Не подставляем выбор из открытого сейчас каталога.
    function pick(primary) {
        if (!canPick || primary === draft?.primary) {
            return
        }
        const next = primary ?? options.inherited.primary
        const switchProvider = next !== provider
        if (!switchProvider && !editable || switchProvider && primary === options.selection.primary) {
            load(true, true)
            return
        }
        draft = switchProvider ? {
            primary,
            parametersFor: next,
            model: null,
            effort: null,
            speed: null
        } : Object.assign({}, draft, {primary})
        save("next", switchProvider)
    }

    function update(field, value) {
        if (editable && draft[field] !== value) {
            draft = Object.assign({}, draft, {[field]: value})
            save()
        }
    }

    // У каждого изменения собственная квитанция. Перезапуск получает
    // ту же пару run/epoch, которую человек видел в момент подтверждения.
    function save(mode = "next", switchProvider = false) {
        if (!canPick || !switchProvider && !editable || mode === "restart" && (!restartable || dirty)) {
            return
        }
        error = ""
        notice = ""
        if (!switchProvider && (conflict || mode === "next" && !dirty)) {
            return
        }
        const query = request("runnerSave")
        query.change = {
            mode,
            requestId: options.nextId,
            expectedRevision: options.revision,
            expectedRun: options.actual?.run || null,
            catalogRevision: switchProvider ? "" : options.catalogRevision,
            selection: draft,
            withSpeed: !switchProvider && withSpeed
        }
        writer.submit(query)
    }

    // У неизвестной записи повторяем исходную команду. Для явного
    // конфликта сначала загружаем свежий каталог, затем ждём согласия.
    function retry() {
        if (uncertain && feed.writable && !busy) {
            writer.submit(Object.assign(request("runnerSave"), {change: uncertain.change}))
        } else if (editable && dirty && !conflict && !error) {
            save()
        } else {
            load(true)
        }
    }

    // Поздний ответ другого узла получает страница в виде уведомления,
    // а текущие поля и данные работающего процесса не меняются.
    function acceptWrite(query, result) {
        if (!matches(query)) {
            return false
        }
        error = result.error || ""
        notice = result.notice || ""
        draft = query.change.selection
        if (result.settings) {
            remember(result.settings)
        }
        catalogReady = !!options?.models?.length && provider === options.provider
            && !["expired", "pipeRunnerChanged", "pipeRunnerNoCatalog", "pipeRunnerUnavailable"]
                .includes(error)
        if (!options || !error && (!catalogReady || !providers.length || query.change.mode === "restart")) {
            observed = ""
        }
        return true
    }
}
