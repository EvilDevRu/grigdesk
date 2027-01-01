import QtQuick
import "../../services"
import "../../state"

QtObject {
    id: session
    required property var history
    required property var writer
    required property var monitor
    required property var receiptReader
    required property var live
    required property bool inTurnReady
    required property DraftStore drafts
    required property Catalog catalog
    required property bool canSend
    property bool connected: true
    property bool changingCards: false
    required property int compactWindow

    property var selected: null
    property var action: null
    property var queuedTuning: null
    property var afterTuning: null
    property var turns: []
    property var notes: []
    property string sendingProvider: ""

    readonly property string chatId: selected?.id || ""
    readonly property bool ready: !!selected && !history.failure && !history.loading
    readonly property var clarification: notes.find(note => note.pending?.chatId === chatId)
    readonly property bool checkingNote: !!clarification
    readonly property bool blocked: changingCards || checkingNote
    readonly property bool busy: blocked || !!action
    readonly property var runningChats: Array.from(new Set(turns.map(item => item.chatId)))
    readonly property var turn: turns.find(item => item.chatId === chatId)
    readonly property bool running: !!turn
    readonly property bool awaitingAck: !!turn?.pending
    readonly property var activeRun: live?.chatId === chatId && live.busy ? live : null
    readonly property bool working: running || !!activeRun
    // Свой запрос виден сразу, в том числе до события старта. При переключении
    // разговоров запрос и серверное состояние относятся только к исходному чату.
    readonly property bool compacting: !!activeRun?.compact
        || (action?.kind === "compact" && action.chatId === chatId)
    // Индикатор показывает запуск сервера, когда его turnId известен: за своим
    // ходом следит опрос, за чужим — состояние запуска. Без сведений о запуске
    // остаётся новейший свой ход, а сообщение в очереди не выдаётся за работу.
    readonly property var progress: activeRun
        ? turns.find(item => item.chatId === chatId && item.turnId === activeRun.turnId) || activeRun
        : turn
    readonly property bool canStop: running && !awaitingAck && !activeRun?.queued
        && (activeRun ? activeRun.turnId === turn.turnId : !inTurnReady && turn.state !== "queued")
    readonly property bool available: connected && ready && !selected.archived && !blocked
    readonly property bool writable: available && !action
    readonly property bool editable: writable && !working
    readonly property bool posting: ["send", "clarify"].includes(action?.kind) && action.chatId === chatId
    readonly property bool tuning: action?.kind === "tuning" && action.chatId === chatId
    readonly property var response: tuning ? queuedTuning || action.options : selected
    readonly property bool waitingToSend: afterTuning?.kind === "send"
    readonly property bool canFollowTuning: tuning && available && !working && !afterTuning
    readonly property bool canEditOptions: editable || canFollowTuning
    readonly property bool canPost: (writable || canFollowTuning) && canSend && !awaitingAck
        && !activeRun?.compact && (!running || !!activeRun)
    readonly property var modelInfo: catalog.modelByKey(catalog.key(selected?.modelRef))
    // У старой беседы может быть лишь имя модели. Такое совпадение годится
    // для подписи и значка, настройки по-прежнему требуют явной пары.
    readonly property var displayModel: catalog.chatModel(selected?.modelRef?.provider || "",
        selected?.modelRef?.model || selected?.model || "")
    readonly property int threshold: {
        const window = selected?.contextWindow || 0
        if (!window || ["unavailable", "legacy-unavailable"].includes(selected?.contextMetric)) {
            return 0
        }
        const limit = modelInfo?.autoCompact && compactWindow ? compactWindow : window
        return Math.floor(Math.min(limit, window * 0.8))
    }
    readonly property real usage: threshold ? Math.min(1, (selected?.contextTokens || 0) / threshold) : 0

    readonly property string contextPercent: threshold
        ? (selected?.contextIsEstimate ? "≈" : "") + Math.round(usage * 100) + "%" : "—"
    readonly property bool nearLimit: usage >= 0.8

    signal started()
    signal failed(string reason, bool saved)
    signal tuningFailed()
    signal committed(string kind)
    signal clarified(string runId, string messageId)
    signal archived()
    signal refreshList()
    signal refreshActivity()
    signal answered()

    // Нажатие действует только в открытом чате и до первого разрыва связи.
    // После возврата пользователь сам решит, отправлять ли прежний черновик.
    onChatIdChanged: afterTuning = null
    onConnectedChanged: {
        if (!connected) {
            afterTuning = null
            queuedTuning = null
        }
    }
    property Connections draftChanges: Connections {
        target: session.drafts
        function onEntriesChanged() {
            if (session.waitingToSend && !session.drafts.matches(session.afterTuning)) {
                session.afterTuning = null
            }
        }
    }

    /**
     * Карточка принадлежит списку, который можно обновить независимо от истории.
     * Перед первым чтением сохраняем только поля для заголовка.
     */
    function open(row, inArchive) {
        selected = {
            id: row.id,
            title: row.title,
            taskId: row.taskId || null,
            model: row.modelName || row.model || "",
            archived: inArchive
        }
        history.reset({kind: "history", chatId: row.id})
    }

    function clear() {
        selected = null
        history.reset({})
    }

    /**
     * Реплика попадёт в текущий запуск только при совпадении возможностей
     * модели и серверного канала. Документы всегда ждут отдельного хода.
     */
    function canClarify(files) {
        if (!inTurnReady || !activeRun?.ready || !modelInfo?.inTurnText) {
            return false
        }
        return !files.length || (!!modelInfo.inTurnImages && files.every(Format.isChatImage))
    }

    /**
     * Одновременно меняем один разговор. Квитанция сохраняет привязку
     * к исходной ревизии, даже если пользователь уже открыл другую карточку.
     */
    function perform(kind, fields) {
        if (!connected || (kind === "send" && !canPost)) {
            return
        }
        // Пока сохраняется скорость или усилие, принимаем одно следующее
        // действие. Его ревизию определит ответ последней записи.
        if (canFollowTuning && (kind === "options" || (kind === "send" && !fields?.resume))) {
            afterTuning = Object.assign({}, fields, {kind, chatId})
            return
        }
        const command = fields?.slashCommand || fields?.userCommand
        if (busy || ((fields?.resume || command) && !editable)) {
            return
        }
        if (kind === "send" && !command && canClarify(fields.files || [])) {
            kind = "clarify"
            fields = Object.assign({}, fields, {runId: activeRun.runId})
        }
        started()
        action = Object.assign({}, fields || {}, {
            module: "chats",
            kind: kind,
            chatId: chatId,
            revision: selected?.revision || 0
        })
        dispatch()
    }

    /**
     * Быстрые изменения используют ту же проверку модели и ревизии, что смена прав.
     * Параметры ответа передаём ядру общей командой изменения настроек.
     */
    function dispatch() {
        const query = Object.assign({}, action)
        delete query.restoredDraftOptions
        if (query.kind === "tuning") {
            query.kind = "options"
        }
        if (query.kind === "send") {
            sendingProvider = selected?.modelRef?.provider || displayModel?.provider || ""
        }
        writer.fetch(query)
    }

    /**
     * Пока запись в пути, следующие нажатия уточняют желаемую пару значений.
     * Повторный запрос получит номер версии из подтверждения первого.
     */
    function tune(effort, speed) {
        if (!canEditOptions || !modelInfo) {
            return
        }
        const options = {
            modelRef: selected.modelRef,
            mode: selected.mode || "",
            effort: effort,
            speed: speed
        }
        if (tuning) {
            queuedTuning = options
        } else {
            perform("tuning", {options: options})
        }
    }

    /**
     * Ядро возвращает проверенную шапку после записи параметров. Ленту оставляем
     * на месте, включая догруженные страницы. Поздний ответ остаётся у своего чата.
     */
    function completeOptions(job, page) {
        const head = page.chat
        const next = queuedTuning
        queuedTuning = null
        const stale = chatId === job.chatId && head?.revision < selected.revision
        if (page.error || stale || !head || head.id !== job.chatId || !(head.revision > job.revision)) {
            afterTuning = null
            action = null
            if (job.kind === "tuning" && chatId === job.chatId) {
                tuningFailed()
            }
            const reason = job.restoredDraftOptions ? "chatDraftOptionsUnsaved" : page.error || "expired"
            failed(reason, false)
            refresh(job.chatId)
            return
        }

        if (chatId === job.chatId) {
            selected = head
        }
        if (next && (next.speed !== head.speed || next.effort !== head.effort)) {
            if (!connected) {
                action = null
                failed("offline", false)
                return
            }
            action = Object.assign({}, job, {
                options: next,
                revision: head.revision
            })
            dispatch()
            return
        }

        const nextAction = afterTuning
        afterTuning = null
        action = null
        if (chatId === job.chatId) {
            committed(job.kind)
            if (nextAction) {
                resumeAfterTuning(nextAction)
            }
        }
        refreshList()
    }

    /**
     * Не превращаем отложенное сообщение в уточнение чужому ходу.
     * Перед запуском заново проверяем доступность чата и состав черновика.
     */
    function resumeAfterTuning(job) {
        if (chatId !== job.chatId || !editable) {
            failed(job.kind === "send" ? "chatSendChanged" : "expired", false)
            return
        }
        if (job.kind === "send" && (!canPost || !drafts.matches(job))) {
            failed("chatSendChanged", false)
            return
        }
        perform(job.kind, job)
    }

    /**
     * При подтверждённой записи повторная отправка создала бы дубликат.
     * При отказе до записи сохраняем черновик и исходную историю.
     */
    function complete(page) {
        const job = action
        if (!job) {
            return
        }
        if (job.kind === "options" || job.kind === "tuning") {
            completeOptions(job, page)
            return
        }
        action = null
        if (page.error) {
            if (page.error === "expired" || page.error === "chatNoteClosed") {
                refresh(job.chatId)
            }
            const staleSend = job.kind === "send" && page.error === "expired"
            failed(staleSend ? "chatSendChanged" : page.error, false)
            return
        }
        if (job.kind === "clarify") {
            const note = noteFactory.createObject(session)
            notes = notes.concat([note])
            note.accept(job, page)
            return
        }
        if (job.kind === "send") {
            track(job, page)
        } else if (job.kind === "compact" && job.text) {
            drafts.acknowledge(job)
        }
        committed(job.kind)
        if (job.kind === "archive" && chatId === job.chatId) {
            refreshList()
            archived()
        } else {
            refresh(job.chatId)
        }
    }

    /**
     * Обновляем ленту только для открытого разговора. Если событие уже
     * запустило чтение, догоняем запись после него без сброса прокрутки.
     */
    function refresh(id) {
        refreshList()
        if (chatId === id) {
            history.refresh()
            refreshActivity()
        }
    }

    /**
     * Свой опрос уже читает шаги запуска из потока событий; отдельное чтение
     * состояния нужно только для хода, который окно не отправляло.
     */
    function tracked(turnId) {
        return !!turnId && turns.some(item => item.chatId === chatId && item.turnId === turnId)
    }

    /**
     * Квитанция и очередь опроса принадлежат конкретной отправке. Новейший ход
     * чата определяет доступность ввода, предыдущие дожидаются своего завершения.
     * Время отправки остаётся запасным началом таймера, пока сервер не сообщит старт.
     */
    function track(job, page) {
        const pending = page.state === "checking" ? job : null
        if (!pending) {
            drafts.acknowledge(job)
        }
        if (!page.turnId) {
            return
        }

        const watcher = turnFactory.createObject(session, {
            chatId: job.chatId,
            turnId: page.turnId,
            state: page.state,
            provider: sendingProvider,
            startedAt: Date.now(),
            pending: pending
        })
        turns = [watcher].concat(turns)
    }

    /**
     * Ответ может прийти уже после смены чата. Подтверждаем только исходный
     * черновик, а при неизвестном ходе оставляем его для ручной проверки.
     */
    function updateTurn(watcher, page) {
        if (page.error) {
            failed(page.error, false)
        }
        if (watcher.pending && !page.error && ["running", "queued", "done"].includes(page.state)) {
            drafts.acknowledge(watcher.pending)
            watcher.pending = null
        }
        if (page.state) {
            watcher.state = page.state
        }
        if (page.turn) {
            watcher.turn = page.turn
        }
        if (page.state === "done" || page.error === "unknownTurn") {
            turns = turns.filter(item => item !== watcher)
            if (page.state === "done" && !page.error) {
                answered()
            }
            refresh(watcher.chatId)
            watcher.destroy()
        }
    }

    function follow(kind) {
        turn?.send(kind)
    }

    property Connections transcript: Connections {
        target: session.history
        function onLoaded(continuation) {
            const chat = session.history.chat
            if (!continuation && chat && chat.id === session.chatId
                    && !(chat.revision < session.selected?.revision)) {
                session.selected = chat
            }
        }
    }
    property Connections receipt: Connections {
        target: session.writer
        function onReceived(page) {
            session.complete(page)
        }
    }
    property Component noteFactory: Component {
        ChatReceipt {
            id: note
            reader: session.receiptReader.independent(note)
            connected: session.connected
            onSettled: (job, error) => {
                session.notes = session.notes.filter(item => item !== note)
                if (error) {
                    session.failed(error, false)
                } else {
                    session.drafts.acknowledge(job)
                    session.committed(job.kind)

                    if (session.chatId === job.chatId) {
                        session.clarified(job.runId, job.messageId)
                    }
                }
                session.refresh(job.chatId)
                note.destroy()
            }
        }
    }
    property Component turnFactory: Component {
        OperationMonitor {
            id: watcher
            required property string chatId
            required property string turnId
            required property string state
            required property string provider
            required property var pending
            // Публичный снимок шагов запуска приходит с каждым опросом.
            property var turn: null
            property double startedAt: 0

            reader: session.monitor.independent(watcher)
            request: session.connected ? {
                module: "chats",
                chatId: watcher.chatId,
                turnId: watcher.turnId
            } : null
            onReceived: page => session.updateTurn(watcher, page)
        }
    }
}
