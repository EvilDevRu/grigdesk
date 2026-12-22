import QtQuick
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
    required property int compactWindow

    property var selected: null
    property var action: null
    property var queuedTuning: null
    property var turn: null
    property var awaitingAck: null
    property string activity: ""
    property string runningProvider: ""
    readonly property string chatId: selected?.id || ""
    readonly property bool ready: !!selected && !history.failure && !history.loading
    readonly property bool busy: !!action || !!clarification.pending
    readonly property bool running: !!turn && turn.chatId === chatId
    readonly property var activeRun: live?.chatId === chatId && live.busy ? live : null
    readonly property bool working: running || !!activeRun
    readonly property bool canStop: running && !awaitingAck && !activeRun?.queued
        && (activeRun ? activeRun.turnId === turn.turnId : !inTurnReady && turn.state !== "queued")
    readonly property bool checkingNote: clarification.pending?.chatId === chatId
    readonly property bool writable: connected && ready && !busy && !selected.archived
    readonly property bool editable: writable && !working
    readonly property bool posting: ["send", "clarify"].includes(action?.kind) && action.chatId === chatId
    readonly property bool tuning: action?.kind === "tuning" && action.chatId === chatId
    readonly property var response: tuning ? queuedTuning || action.options : selected
    readonly property bool canPost: writable && canSend && !awaitingAck && !activeRun?.compact
        && (!turn || (running && !!activeRun))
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

    readonly property bool nearLimit: usage >= 0.8

    signal started()
    signal failed(string reason, bool saved)
    signal committed(string kind)
    signal created(var row)
    signal archived()
    signal refreshList()
    signal refreshActivity()
    signal answered()

    /**
     * Карточка принадлежит списку, который можно обновить независимо от истории.
     * Перед первым чтением сохраняем только поля для заголовка.
     */
    function open(row, inArchive) {
        selected = {
            id: row.id,
            title: row.title,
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
        return !files.length || (!!modelInfo.inTurnImages
            && files.every(path => /\.(png|jpe?g|gif|webp)$/i.test(String(path))))
    }

    /**
     * Одновременно меняем один разговор. Квитанция сохраняет привязку
     * к исходной ревизии, даже если пользователь уже открыл другую карточку.
     */
    function perform(kind, fields) {
        if (!connected || busy || (kind === "send" && !canPost)) {
            return
        }
        if (kind === "send" && canClarify(fields.files || [])) {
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
     * Текст, подготовленный для нового разговора, остаётся в клиенте.
     */
    function dispatch() {
        const query = Object.assign({}, action)
        if (query.kind === "tuning") {
            query.kind = "options"
        }
        delete query.editorText
        if (query.kind === "send") {
            runningProvider = selected?.modelRef?.provider || displayModel?.provider || ""
        }
        writer.fetch(query)
    }

    /**
     * Пока запись в пути, следующие нажатия уточняют желаемую пару значений.
     * Повторный запрос получит номер версии из подтверждения первого.
     */
    function tune(effort, speed) {
        if (!connected || (!editable && !tuning) || !modelInfo) {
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
            action = null
            failed(page.error || "expired", false)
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

        action = null
        if (chatId === job.chatId) {
            committed(job.kind)
        }
        refreshList()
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
            clarification.accept(job, page)
            return
        }
        if (job.kind === "send") {
            awaitingAck = page.state === "checking" ? job : null
            if (!awaitingAck) {
                drafts.acknowledge(job)
            }
        }
        committed(job.kind)
        if (job.kind === "send" && page.turnId) {
            activity = ""
            turn = {
                chatId: job.chatId,
                turnId: page.turnId,
                state: page.state
            }
        }
        if (job.kind === "new") {
            if (job.editorText && page.chat?.id) {
                drafts.appendBlock(page.chat.id, job.editorText)
            }
            created(page.chat)
        } else if (job.kind === "archive" && chatId === job.chatId) {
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
     * Опрос и остановка адресованы одному ходу. При остановке не ставим
     * очередной опрос в очередь до получения ответа от сервера.
     */
    function follow(kind) {
        progress.send(kind)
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
    property ChatReceipt clarification: ChatReceipt {
        reader: session.receiptReader
        connected: session.connected
        onSettled: (job, error) => {
            if (error) {
                session.failed(error, false)
            } else {
                session.drafts.acknowledge(job)
                session.committed(job.kind)
            }
            session.refresh(job.chatId)
        }
    }
    property OperationMonitor progress: OperationMonitor {
        reader: session.monitor
        request: session.connected && session.turn ? Object.assign({module: "chats"}, session.turn) : null
        onReceived: page => {
            if (page.error) {
                session.failed(page.error, false)
            }
            // Не стираем текст после обрыва, пока сервер не подтвердил сам ход.
            // Проверка сверяет и состав черновика, набранного за это время.
            if (session.awaitingAck && !page.error && ["running", "queued", "done"].includes(page.state)) {
                session.drafts.acknowledge(session.awaitingAck)
                session.awaitingAck = null
            }
            session.activity = page.details || ""
            if (page.state === "done" || page.error === "unknownTurn") {
                const id = session.turn.chatId
                if (page.state === "done" && !page.error) {
                    session.answered()
                }
                session.awaitingAck = null
                session.turn = null
                session.refresh(id)
            }
        }
    }
}
