import QtQuick
import "../../state"

QtObject {
    id: start
    required property var desk
    required property Pages list
    required property Pages history
    required property bool listVerified

    property var source: null
    property string preferred: ""
    property string localId: ""
    property string seeded: ""
    property bool showing: false
    property bool creating: false
    property string opening: ""
    property string failure: ""
    property var options: null
    property var submitted: null
    property int expectedRevision: 1
    property bool applying: false
    property var queued: null
    property var pendingOptions: new Map()
    property bool restoring: false
    readonly property string wanted: source?.draftModel || preferred
    readonly property bool waiting: !!source && !creating && !failure
    readonly property bool composing: showing || (!!opening && opening === session.chatId)
    readonly property var header: composing ? Object.assign({
        title: source?.title || session.selected?.title || ""
    }, options || form.workspaceOptions()) : null
    readonly property bool canEdit: composing && desk.connected && !!options && !failure
    readonly property bool choiceChanged: !!options && !!submitted && !sameOptions(submitted, options)
    readonly property bool canFinish: desk.connected && !!opening && opening === session.chatId
        && !applying && !history.loading && !session.busy
        && (!restoring || (!history.refreshing && !catalog.fetching))
        && (session.canSend || (!list.loading && !!list.query.kind))
    readonly property var catalog: desk.catalog
    readonly property var drafts: desk.drafts
    readonly property var session: desk.session
    readonly property var writer: desk.readers.writer.independent(start)
    readonly property var lookup: desk.readers.registry.independent(start)

    signal opened()
    signal created(var row, bool foreground)
    signal problem(string reason)

    property WorkspaceModel workspace: WorkspaceModel {}
    property ChatForm form: ChatForm {
        catalog: start.catalog
        chat: ({})
    }

    /**
     * Локальный ключ не годится для серверного запроса. Внутри профиля
     * у разных проектов, задач и заготовок редактора независимые черновики.
     */
    function begin(origin, model) {
        queued = null
        opening = ""
        source = origin
        preferred = model
        localId = "@" + Qt.md5(JSON.stringify(origin))
        failure = ""
        options = null
        submitted = null
        expectedRevision = 1
        applying = false
        seeded = ""

        const draft = drafts.get(localId)
        if (origin.draft && !draft.text && !draft.files.length) {
            drafts.put(localId, origin.draft, [])
            seeded = origin.draft
        }
        if (!session.selected) {
            reveal()
        }
        prepare()
        if (source && !showing) {
            reveal()
        }
        requestCard()
    }

    // Ускоряем только первый вход без каталога. Пока в памяти есть модели,
    // не запускаем вторую проверку параллельно с обновлением общего списка.
    function requestCard() {
        if (waiting && desk.localMode && catalog.fetching && !catalog.models.length) {
            const split = wanted.indexOf("/")
            const provider = split > 0 ? wanted.slice(0, split) : ""
            lookup.fetch({module: "catalog", kind: "chatModels", provider})
        }
    }

    // До ответа сервера у черновика нет ни истории, ни идентификатора чата.
    // При повторном нажатии возвращаем фокус, не создавая вторую запись.
    function reveal() {
        if (!composing) {
            session.clear()
            showing = true
        }
        opened()
    }

    /**
     * Ключ локального черновика построен из текста заготовки, поэтому другой
     * заготовкой он уже не откроется. Нетронутую заготовку не оставляем в настройках.
     */
    function releaseLocal() {
        if (!seeded || !localId) {
            return
        }

        const draft = drafts.get(localId)
        if (draft.text === seeded && !draft.files.length) {
            drafts.put(localId, "", [])
        }
        seeded = ""
    }

    /**
     * Уход из черновика отменяет ожидание каталога и отложенную отправку.
     * Уже начатый PATCH дожидается ответа отдельно от открытого разговора.
     */
    function leave() {
        queued = null
        deferChoice(opening)
        opening = ""
        applying = false
        restoring = false
        showing = false
        if (!creating) {
            lookup.reset()
            releaseLocal()
            source = null
            failure = ""
            localId = ""
            options = null
            submitted = null
        }
    }

    // В памяти окна сохраняются только подтверждённые параметры и их основание.
    // Отложенное сообщение никогда не входит в этот снимок.
    function deferChoice(id) {
        if (id && choiceChanged) {
            pendingOptions.set(id, {options, submitted, revision: expectedRevision})
        }
    }

    /**
     * При возврате привязываем выбор к открытому чату и ждём его историю.
     * Пока создаётся другой чат, параметры обоих остаются раздельными.
     */
    function resume(id) {
        const saved = pendingOptions.get(id)
        if (creating || opening || !desk.connected || !saved) {
            return
        }

        pendingOptions.delete(id)
        options = saved.options
        submitted = saved.submitted
        expectedRevision = saved.revision
        restoring = true
        opening = id
    }

    function forget(id) {
        pendingOptions.delete(id)
        if (opening === id) {
            opening = ""
        }
    }

    /**
     * При обрыве связи отзываем несохранённый выбор. Запрос создания ещё может
     * вернуть свой id, чтобы текст и вложения получили ключ чата этого профиля.
     */
    function connectionLost() {
        const dropped = ((creating || !!opening) && choiceChanged) || pendingOptions.size > 0
        pendingOptions.clear()
        options = submitted
        leave()
        if (dropped) {
            problem("chatDraftOptionsUnsaved")
        }
    }

    /**
     * При смене машины мост сам отзывает запросы. Не переносим текст или
     * намерение отправить сообщение в другой профиль даже при совпадении id.
     */
    function reset() {
        writer.reset()
        creating = false
        connectionLost()
    }

    /**
     * При холодном запуске достаточно одной подходящей карточки. Если она
     * не подошла, обычный выбор выполняется по полному списку после проверки.
     */
    function prepare() {
        if (!waiting || !desk.connected) {
            return
        }

        form.prepare("new", source, preferred, desk.prefs)
        const missing = catalog.partial && wanted && form.modelKey !== wanted
        if (missing || !form.valid || (source.draftModel && !form.agent?.soundDraft)) {
            if (!catalog.fetching) {
                reject(source.draftModel ? "soundNoModel" : catalog.modelProblem)
            }
            return
        }

        lookup.reset()
        options = form.options()
        submitted = options
        creating = true
        writer.fetch({
            module: "chats",
            kind: "new",
            listTurnReady: listVerified && list.turnReady && !list.failure,
            listOptionsReady: list.optionsReady,
            title: source.boardTask ? source.title : "",
            options
        })
    }

    // Не повторяем запись самостоятельно при неизвестном результате.
    // После ошибки пользователь может исправить текст и повторить создание.
    function reject(reason) {
        queued = null
        failure = reason
        if (!showing) {
            leave()
            resume(session.chatId)
        }
        problem(reason)
    }

    // Запрашиваем свежие данные после явной команды. Ошибка создания
    // уже сняла отправку, её потребуется подтвердить заново.
    function retry() {
        if (failure && showing && desk.connected) {
            problem("")
            options = null
            submitted = null
            catalog.refreshModels()
            failure = ""
            requestCard()
        }
    }

    /**
     * Сначала копируем вложения, чтобы при удалении временного ключа
     * DraftStore не освободил картинки из буфера обмена раньше времени.
     */
    function complete(page) {
        if (!creating) {
            return
        }
        creating = false
        const head = page.chat
        if (page.error || !head?.id) {
            reject(page.error || "invalid")
            return
        }

        const id = localId
        const draft = drafts.get(id)
        const keep = draft.text || draft.files.length
        if (keep) {
            drafts.put(head.id, draft.text, draft.files)
        }
        if (queued) {
            queued = Object.assign({}, queued, {chatId: head.id})
        }
        const foreground = showing
        if (foreground) {
            opening = head.id
        } else {
            deferChoice(head.id)
        }
        created(head, foreground)
        showing = false
        source = null
        localId = ""
        seeded = ""
        if (keep) {
            drafts.put(id, "", [])
        }
        if (!foreground) {
            resume(session.chatId)
        }
    }

    /**
     * Только явная отправка ставит одну реплику в очередь. При неизвестной
     * модели запоминаем предпочтение, чтобы не отдать текст запасной модели.
     */
    function submit() {
        if (!composing || queued || failure || !desk.connected) {
            return
        }
        const chatId = showing ? localId : opening
        const draft = drafts.get(chatId)
        queued = {
            chatId,
            text: draft.text,
            files: Array.from(draft.files),
            model: options ? catalog.key(options.modelRef) : wanted
        }
    }

    // Изменения поверх уже отправленного PATCH живут только в этом черновике.
    // Предыдущую отправку после смены адресата нужно подтвердить заново.
    function change(values) {
        if (canEdit) {
            queued = null
            options = Object.assign({}, options, values)
        }
    }

    function sameOptions(first, second) {
        return catalog.key(first.modelRef) === catalog.key(second.modelRef)
            && ["mode", "effort", "speed"].every(key => (first[key] || "") === (second[key] || ""))
    }

    // Сверяем именно отправленные параметры, даже если на экране уже выбран
    // другой исполнитель. Чужая правка не должна затереться нашим черновиком.
    function matches(head) {
        const expected = submitted
        return head?.id === opening && head.revision === expectedRevision && !head.hasSession
            && workspace.same(expected.workdir, head.workdir)
            && String(head.taskId ?? "") === String(expected.taskId ?? "")
            && head.boardTask?.source === expected.boardTask?.source
            && head.boardTask?.id === expected.boardTask?.id
            && sameOptions(head, expected)
    }

    /**
     * Пока создаётся чат, объединяем изменения в один выбор. Каждую следующую
     * запись и единственную отправку разрешает только подтверждённая пустая история.
     */
    function deliver() {
        if (!canFinish) {
            return
        }

        const job = queued
        const changed = choiceChanged
        if (!job && !changed) {
            opening = ""
            return
        }
        const empty = !history.count && (!restoring
            || (history.chat?.id === opening && history.window?.end === 0))
        if (!session.editable || !empty || !matches(session.selected)
                || !catalog.modelByKey(catalog.key(options.modelRef))) {
            opening = ""
            queued = null
            problem(restoring ? "chatDraftOptionsUnsaved" : job ? "chatSendChanged" : "expired")
            return
        }
        if (changed) {
            applying = true
            submitted = options
            expectedRevision++
            session.perform("options", {
                draftOptions: true,
                restoredDraftOptions: restoring,
                resetFrom: session.selected.modelRef,
                options
            })
            return
        }

        opening = ""
        queued = null
        if (!session.canPost || !drafts.matches(job)
                || (job.model && job.model !== catalog.key(session.selected.modelRef))) {
            problem("chatSendChanged")
            return
        }
        session.perform("send", {text: job.text, files: job.files})
    }

    // Дожидаемся обработчика Pages.loaded, который заменяет краткую карточку
    // актуальной шапкой. Поле ввода принимает Enter и в этом промежутке.
    onCanFinishChanged: {
        if (canFinish) {
            Qt.callLater(deliver)
        }
    }

    property Connections confirmation: Connections {
        target: start.session
        enabled: start.applying

        function onCommitted(kind) {
            if (kind === "options") {
                start.applying = false
            }
        }

        function onFailed(reason, saved) {
            start.queued = null
            start.opening = ""
            start.applying = false
        }
    }

    property Connections result: Connections {
        target: start.writer
        function onReceived(page) {
            start.complete(page)
        }
    }
    property Connections earlyResult: Connections {
        target: start.lookup
        function onReceived(page) {
            if (start.waiting && !page.error && page.rows) {
                start.catalog.showChatModels(page.rows)
            }
        }
    }
    property Connections changes: Connections {
        target: start.catalog
        // Отзываем ожидающую отправку при смене доступа или установки адресата.
        // Обновление сведений о другом исполнителе не затрагивает черновик.
        function onProvidersInvalidated(accessChanged, installation) {
            if (!accessChanged && !installation) {
                return
            }
            if (start.waiting) {
                start.requestCard()
            }
            const model = start.queued?.model
            if (start.queued && (!model || [accessChanged, installation].includes(model.split("/")[0]))) {
                start.queued = null
            }
        }
        function onModelsChanged() {
            if (start.waiting && start.catalog.models.length) {
                Qt.callLater(start.prepare)
            }
        }
        function onFetchingChanged() {
            if (start.waiting && !start.catalog.fetching) {
                Qt.callLater(start.prepare)
            }
        }
    }
    property Connections edits: Connections {
        target: start.drafts
        function onEntriesChanged() {
            if (start.queued && !start.drafts.matches(start.queued)) {
                start.queued = null
            }
        }
    }
}
