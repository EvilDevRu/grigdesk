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
    property var queued: null
    readonly property string wanted: source?.draftModel || preferred
    readonly property bool waiting: !!source && !creating && !failure
    readonly property bool composing: showing || (!!opening && opening === session.chatId)
    readonly property bool canFinish: !!opening && opening === session.chatId
        && !history.loading && !session.busy && (session.canSend || (!list.loading && !!list.query.kind))
    readonly property var catalog: desk.catalog
    readonly property var drafts: desk.drafts
    readonly property var session: desk.session
    readonly property var writer: desk.readers.writer.independent(start)
    readonly property var lookup: desk.readers.registry.independent(start)

    signal opened()
    signal created(var row, bool foreground)
    signal problem(string reason)

    // Если есть предпочтение, автоматический переход к другой модели разрешён
    // лишь по полному списку. Раннюю карточку проверяем в отдельной форме.
    property WorkspaceModel workspace: WorkspaceModel {}
    property Catalog partial: Catalog {
        reader: null
        workspaceReader: null
    }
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

    // В демо нет сетевого каталога. В рабочем режиме выбираем тот же
    // приоритет и при первом открытии, и после явного повтора.
    function requestCard() {
        if (waiting && desk.localMode) {
            const split = wanted.indexOf("/")
            const provider = split > 0 ? wanted.slice(0, split) : ""
            lookup.fetch({module: "catalog", kind: "chatModels", provider})
        }
    }

    // До ответа сервера у черновика нет ни истории, ни идентификатора чата.
    // При повторном нажатии возвращаем фокус, не создавая вторую запись.
    function reveal() {
        if (!showing) {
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
        opening = ""
        showing = false
        if (!creating) {
            lookup.reset()
            releaseLocal()
            source = null
            failure = ""
            localId = ""
        }
    }

    /**
     * При смене машины мост сам отзывает запросы. Не переносим текст или
     * намерение отправить сообщение в другой профиль даже при совпадении id.
     */
    function reset() {
        creating = false
        leave()
    }

    /**
     * При холодном запуске достаточно одной подходящей карточки. Если она
     * не подошла, обычный выбор выполняется по полному списку после проверки.
     */
    function prepare(early = false) {
        if (!waiting || !desk.connected) {
            return
        }

        form.catalog = early ? partial : catalog
        form.prepare("new", source, preferred, desk.prefs)
        if ((early || (catalog.previewing && catalog.fetching)) && wanted && form.modelKey !== wanted) {
            return
        }
        if (!form.valid || (source.draftModel && !form.agent?.soundDraft)) {
            if (!catalog.fetching && !early) {
                reject(source.draftModel ? "soundNoModel" : catalog.modelProblem)
            }
            return
        }

        lookup.reset()
        options = form.options()
        creating = true
        if (early) {
            catalog.showChatModels(partial)
        }
        writer.fetch({
            module: "chats",
            kind: "new",
            listTurnReady: listVerified && list.turnReady && !list.failure,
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
        }
        problem(reason)
    }

    // Запрашиваем свежие данные после явной команды. Ошибка создания
    // уже сняла отправку, её потребуется подтвердить заново.
    function retry() {
        if (failure && showing && desk.connected) {
            problem("")
            options = null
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
            queued = Object.assign({}, queued, {chatId: head.id, options})
        }
        opening = showing ? head.id : ""
        created(head, showing)
        showing = false
        source = null
        localId = ""
        seeded = ""
        if (keep) {
            drafts.put(id, "", [])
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
            options: showing ? null : options,
            text: draft.text,
            files: Array.from(draft.files),
            model: options ? catalog.key(options.modelRef) : wanted
        }
    }

    // Подтверждение должно соответствовать выбранным модели, правам и папке.
    // В частности, сервер не может молча переадресовать вложения другой задаче.
    function matches(head, job) {
        const expected = job.options
        return head?.id === job.chatId && head.revision === 1
            && workspace.same(expected.workdir, head.workdir)
            && String(head.taskId ?? "") === String(expected.taskId ?? "")
            && head.boardTask?.source === expected.boardTask?.source
            && head.boardTask?.id === expected.boardTask?.id
            && catalog.key(head.modelRef) === catalog.key(expected.modelRef)
            && (!job.model || job.model === catalog.key(head.modelRef))
            && ["mode", "effort", "speed"].every(key => (head[key] || "") === (expected[key] || ""))
    }

    /**
     * Отправляем только в первую подтверждённую ревизию созданного разговора.
     * Смена черновика или активного разговора снимает поручение.
     */
    function deliver() {
        if (!canFinish) {
            return
        }

        opening = ""
        const job = queued
        if (!job) {
            return
        }
        queued = null
        if (!job.options || !session.editable || !session.canPost || history.count
                || !drafts.matches(job) || !matches(session.selected, job)) {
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

    property Connections result: Connections {
        target: start.writer
        function onReceived(page) {
            start.complete(page)
        }
    }
    property Connections earlyResult: Connections {
        target: start.lookup
        function onReceived(page) {
            if (start.waiting && page.rows?.models?.length) {
                start.partial.models = page.rows.models
                start.partial.showAllModels = !!page.rows.showAllModels
                start.prepare(true)
            }
        }
    }
    property Connections changes: Connections {
        target: start.catalog
        function onProvidersInvalidated(accessChanged) {
            if (accessChanged && start.waiting) {
                start.requestCard()
            }
            if (accessChanged && start.queued && (!start.queued.model
                    || start.queued.model.startsWith(accessChanged + "/"))) {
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
