import QtQuick
import "../../state" as State

QtObject {
    id: inbox
    required property var host
    required property var memory
    required property bool single
    readonly property var labels: host.nav.labels
    readonly property var desk: host.nav.desk
    readonly property var writer: desk.channelWriter
    readonly property var sourceReader: desk.readers.inboxDetail
    readonly property bool source: !!target?.chatId
    readonly property bool loading: listing || reading
    readonly property var rows: mergeRows()
    readonly property var queue: rows.filter(row => row.remaining > 0)
    readonly property var past: rows.filter(row => row.remaining === 0)
    readonly property string query: search.trim().toLowerCase()
    readonly property var chatOptions: collectChats()
    readonly property bool filtered: !!query || !!chatFilter
    readonly property var matches: (history ? past : queue).filter(row =>
        (!chatFilter || chatKey(row) === chatFilter) && matchesSearch(row))
    readonly property var pending: (card?.messages || []).filter(m => !m.decision).map(m => m.messageRef)
    readonly property bool locked: !card || readOnly || !writer.available || writer.running
        || failure === "inboxUncertain" || failure === "inboxChanged"
    readonly property bool blocked: locked || loading
    readonly property bool writing: writer.pending?.module === "inbox" && writer.pending.kind === "task"
        && writer.pending.ref === target?.ref
    readonly property bool analyzing: !!pending.length && judging === card?.ref

    property bool mounted: false
    property bool history: false
    property string search: ""
    property string chatFilter: ""
    property var feed: []
    property var taskBoards: null
    property var target: null
    property var pinned: null
    property var card: null
    property bool opened: false
    property var selection: []
    property string note: ""
    property string receipt: ""
    property string notice: ""
    property bool filesOmitted: false
    property string failure: ""
    property string listFailure: ""
    property string judging: ""
    property bool partial: false
    property bool truncated: false
    property bool listing: false
    property bool reading: false
    property bool readOnly: true
    property bool refreshDue: false

    signal confirm(string title, string hint, var callback)
    signal chooseBoard(string hint, var boards, bool hasFiles, var callback)
    signal cancelConfirmation()
    signal locate(string ref)

    function projectTitle(id) {
        return id ? desk.catalog?.project(id)?.title || id : ""
    }

    function matchesSearch(row) {
        return !query || [row.title, row.source, row.label, row.project, projectTitle(row.project)]
            .join(" ").toLowerCase().includes(query)
    }

    function chatKey(row) {
        return row.channel === "telegram" ? "telegram:" + row.source : row.channel
    }

    // Обе вкладки дают общий набор чатов и тем. В публичной строке есть только
    // подпись источника. У GitHub это отдельный issue, поэтому группируем весь канал.
    function collectChats() {
        const keys = new Set(rows.map(row => chatKey(row)))

        if (chatFilter) {
            keys.add(chatFilter)
        }

        const options = Array.from(keys, id => ({
            id,
            label: id.startsWith("telegram:") ? id.slice("telegram:".length) || labels.telegram
                : id === "github" ? labels.github : id
        }))

        options.sort((a, b) => a.label.localeCompare(b.label))
        options.unshift({
            id: "",
            label: labels.all
        })

        return options
    }

    // Запрос Telegram ограничен чатом и темой. Он может вернуть обращение,
    // которого нет на первой странице общей очереди. Сопоставляем только по ref.
    function mergeRows() {
        if (!pinned) {
            return feed
        }
        if (!feed.some(row => row.ref === pinned.ref)) {
            return [pinned].concat(feed)
        }
        return feed.map(row => row.ref === pinned.ref ? pinned : row)
    }

    // Выбор, пояснение и результат операции принадлежат конкретной карточке.
    // При повторном чтении той же карточки не переносим их на соседнюю.
    function clearCard() {
        target = null
        pinned = null
        card = null
        opened = false
        selection = []
        note = ""
        receipt = ""
        notice = ""
        filesOmitted = false
        failure = ""
        readOnly = true
    }

    // Переход из Telegram открывает только переданную ссылку. Отдельное чтение
    // списка заполняет левую колонку и не может подменить выбранное обращение.
    function reload() {
        if (!mounted) {
            return
        }
        refreshDue = false
        host.reader.reset()
        sourceReader.reset()
        listing = true
        reading = source
        if (source) {
            sourceReader.fetch({
                module: "inbox",
                kind: "detail",
                ref: target.ref,
                chatId: target.chatId,
                threadId: target.threadId
            })
        }
        host.reader.fetch({
            module: "inbox",
            kind: "list",
            ref: source ? "" : target?.ref || "",
            preview: !single && !target && !filtered,
            history
        })
    }

    // При исчезновении исходной группы сохраняем её адрес до явного выбора.
    // Ошибка не должна автоматически направить действие на первую строку списка.
    function receiveCard(reply) {
        const next = reply.item
        if (reply.error || !next || (target && next.ref !== target.ref)) {
            card = null
            pinned = null
            readOnly = true
            if (failure !== "inboxUncertain") {
                failure = reply.error || "inboxChanged"
            }
            return
        }

        // Ошибка чтения временно скрывает карточку. После восстановления
        // связи нельзя заново отметить всё, что оператор уже снял с выбора.
        const fresh = !opened
        if (!target) {
            target = {ref: next.ref}
        }
        if (source) {
            pinned = reply.rows?.[0] || null
        }
        card = next
        opened = true
        readOnly = !!reply.readOnly
        history = !pending.length
        selection = fresh ? pending.slice() : selection.filter(id => pending.includes(id))
        if (failure !== "inboxUncertain") {
            failure = ""
        }
        if (fresh) {
            locate(next.ref)
        }
    }

    // Последнее состояние списка не зависит от успеха запроса по теме.
    // При недоступном источнике не показываем счётчики как полную сводку.
    function receiveList(reply) {
        listing = false
        listFailure = reply.error || ""
        taskBoards = reply.error ? [] : reply.taskBoards ?? null
        judging = reply.judging || ""
        partial = !!reply.partial
        truncated = !!reply.truncated
        feed = reply.rows || []
        if (!source) {
            if (target || !single && reply.item) {
                receiveCard(reply)
            } else if (!single && matches.length) {
                open(matches[0])
            }
        }
    }

    function open(row) {
        if (row.ref !== target?.ref) {
            clearCard()
            target = {ref: row.ref}
        }
        reload()
    }

    function tab(value) {
        if (history !== value) {
            history = value
            selectFirst()
        }
    }

    // Если открытая карточка осталась в выборке, сохраняем отмеченные
    // сообщения и пояснение. Иначе убираем её вместе с прежними действиями.
    function filterChat(value) {
        if (chatFilter === value) {
            return
        }

        chatFilter = value

        if (target && matches.some(row => row.ref === target.ref)) {
            locate(target.ref)
        } else {
            selectFirst()
        }
    }

    // Для широкого окна сразу открываем первую подходящую строку.
    // На телефоне вкладка остаётся списком до нажатия человеком.
    function selectFirst() {
        clearCard()
        if (!single && matches.length) {
            open(matches[0])
        } else if (loading) {
            reload()
        }
        locate("")
    }

    function back() {
        if (!single || !target) {
            return false
        }
        clearCard()
        if (loading) {
            reload()
        }
        return true
    }

    function toggle(id) {
        if (!blocked && pending.includes(id)) {
            selection = selection.includes(id) ? selection.filter(ref => ref !== id) : selection.concat([id])
        }
    }

    // Подтверждение относится к одной ревизии и точному набору сообщений.
    // Для возврата дополнительно проверяем версию решения о пропуске.
    function ask(kind, entry = null) {
        if (blocked || (!entry && !selection.length)) {
            return
        }

        const request = {
            module: "inbox",
            kind,
            revision: card.revision,
            ref: card.ref,
            messageRefs: entry ? [entry.messageRef] : selection.slice()
        }
        let title = labels.inboxDismiss
        let hint = labels.inboxDismissHint
        if (kind === "reset") {
            if (entry?.decision?.status !== "skipped") {
                return
            }
            title = labels.inboxReset
            hint = labels.inboxResetHint
            request.decisionId = entry.decision.decisionId
            request.decisionVersion = entry.decision.version
        } else if (kind === "task") {
            title = labels.inboxTask
            hint = card.channel?.id === "telegram" ? labels.inboxTaskHint : labels.inboxTaskHintPlain
            request.note = note.trim()

            if (taskBoards?.length === 0) {
                failure = "inboxNoTracker"
                return
            }

            const hasFiles = card.messages.some(m => selection.includes(m.messageRef)
                && !!m.attachments?.length)
            const only = taskBoards?.[0]

            if (taskBoards?.length > 1 || (only?.projects && failure === "inboxTaskFields")) {
                chooseBoard(hint, taskBoards, hasFiles, (board, group) => submit(request, board, group))
                return
            }
            if (only) {
                hint = only.name + "\n\n" + hint
                if (hasFiles && !only.attachments) {
                    hint += "\n\n" + labels.inboxWithoutFiles
                }
                confirm(title, hint, () => submit(request, only))
                return
            }
        }
        confirm(title, hint, () => submit(request))
    }

    // Подтверждение сохраняет конкретное подключение и выбор сообщений.
    // Поколение ноль тоже значимо и должно дойти до сервера.
    function submit(request, board = null, group = "") {
        if (!mounted || blocked || card.ref !== request.ref || card.revision !== request.revision) {
            return
        }
        if (board) {
            request.board = board.id
            request.generation = board.generation
            request.boardName = board.name
            if (group) {
                request.groupId = Number(group)
            }
        }
        failure = ""
        receipt = ""
        notice = ""
        filesOmitted = false
        if (!writer.submit(request)) {
            failure = "offline"
        }
    }

    // После подтверждения сервер заново определяет оставшиеся сообщения.
    // Пока запись выполнялась, человек мог перейти к другой карточке.
    function complete(request, reply) {
        if (request.ref === target?.ref) {
            if (reply.error) {
                failure = reply.error
                return
            }
            const created = request.boardName ? labels.inboxTaskCreated.replace("{board}", request.boardName)
                : labels.inboxTaskDone
            receipt = reply.taskId ? created.replace("{id}", reply.taskId)
                : labels.inboxDecisionDone
            notice = reply.notice || ""
            filesOmitted = !!reply.filesOmitted
            note = ""
            card = null
            opened = false
            selection = []
        } else if (reply.error || reply.notice) {
            host.events.problem(reply.error || reply.notice, false)
        }
        reload()
    }

    Component.onCompleted: {
        const direct = memory.target
        memory.target = null
        history = !direct && !!memory.history
        search = direct ? "" : memory.search || ""
        // У перехода из GitHub может быть конкретный Issue. Только кнопка
        // всей очереди снимает выбор и разрешает открыть первое совпадение.
        if (direct?.channel === "github") {
            chatFilter = "github"
            target = direct.ref ? {ref: direct.ref} : null
        } else {
            chatFilter = direct ? "" : memory.chatFilter || ""
            target = direct || memory.selected || null
        }
        mounted = true
        // Loader назначает ширину после создания страницы. Первое чтение
        // должно знать, будет ли рядом со списком видна карточка.
        Qt.callLater(reload)
    }

    onSingleChanged: {
        if (mounted && !single && !loading && !target && matches.length) {
            open(matches[0])
        }
    }

    property Connections leaving: Connections {
        target: inbox.host
        function onLeaving() {
            inbox.mounted = false
            inbox.sourceReader.reset()
            inbox.cancelConfirmation()
            inbox.memory.history = inbox.history
            inbox.memory.search = inbox.search
            inbox.memory.chatFilter = inbox.chatFilter
            inbox.memory.selected = inbox.single ? null : inbox.target
        }
    }
    property Connections listResults: Connections {
        target: inbox.host.reader
        function onReceived(reply) {
            if (inbox.mounted && inbox.listing) {
                inbox.receiveList(reply)
            }
        }
    }
    property Connections sourceResults: Connections {
        target: inbox.sourceReader
        function onReceived(reply) {
            if (inbox.mounted && inbox.reading) {
                inbox.reading = false
                inbox.receiveCard(reply)
            }
        }
    }
    property Connections writeResults: Connections {
        target: inbox.writer
        function onFinished(request, reply) {
            if (inbox.mounted && request.module === "inbox") {
                inbox.complete(request, reply)
            }
        }
        function onAvailableChanged() {
            if (!inbox.mounted) {
                return
            }
            if (inbox.writer.available) {
                inbox.reload()
            } else {
                inbox.cancelConfirmation()
                inbox.host.reader.reset()
                inbox.sourceReader.reset()
                inbox.listing = false
                inbox.reading = false
                inbox.judging = ""
            }
        }
    }
    property State.InboxWatch watcher: State.InboxWatch {
        reader: inbox.desk.readers.inboxWatch
        active: inbox.mounted && inbox.writer.available
        onInvalidated: inbox.refreshDue = true
    }

    // Во время подтверждения не подменяем снимок за спиной оператора.
    // Серия событий сводится к одному чтению после окончания записи.
    property Timer refresh: Timer {
        interval: 800
        running: inbox.mounted && inbox.writer.available && inbox.refreshDue && !inbox.loading
            && !inbox.writer.running && !inbox.host.dialog
        onTriggered: inbox.reload()
    }
}
