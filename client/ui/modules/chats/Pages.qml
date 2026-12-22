import QtQuick

ListModel {
    id: pages
    required property var reader
    property HistoryProjection projection: HistoryProjection {}
    property var query: ({})
    property var chat: null
    property int compactWindow: 0
    property bool turnReady: false
    property bool inTurnReady: false
    property var summary: ({})
    property string cursor: ""
    property string failure: ""
    property bool loading: false
    property bool extending: false

    property bool keepPosition: false
    property int firstOffset: 0
    property var window: null
    property var staging: null
    property bool refreshPending: false
    readonly property bool refreshing: !!staging

    signal loaded(bool continuation)
    signal missing(string id)
    signal refreshFailed()

    /**
     * Сохраняем отдельные совпадения исходных реплик и действий даже после
     * сворачивания в общий ответ. Индексы действуют до следующей загрузки.
     */
    function matches(needle, labels) {
        const found = []
        const contains = text => text.toLowerCase().includes(needle)
        for (let i = 0; i < count; ++i) {
            const row = get(i)
            for (let j = 0; j < row.progress.count; ++j) {
                const step = row.progress.get(j)
                if (contains(step.title) || labels && !step.explanation
                    && contains(projection.tool(step.title, labels).label)) {
                    found.push({
                        index: i,
                        step: j
                    })
                }
            }

            let matched = contains(row.text)
            for (let j = 0; !matched && j < row.files.count; ++j) {
                matched = contains(row.files.get(j).fileName)
            }
            if (matched) {
                found.push({
                    index: i,
                    step: -1
                })
            }
        }
        return found
    }

    /**
     * Смена области отменяет даже отложенный результат предыдущей страницы.
     * Пустой запрос оставляет ленту закрытой, не читая историю в фоне.
     */
    function reset(params) {
        reader.reset()
        staging = null
        refreshPending = false
        projection.first = null
        window = null
        firstOffset = 0
        chat = null
        clear()
        query = params
        cursor = ""
        failure = ""
        loading = false
        if (query.kind) {
            fetch(false)
        }
    }

    /**
     * Курсор обновляется только после успешного чтения. Повтор продолжения
     * использует прежнее значение и сохраняет уже показанные строки.
     */
    function fetch(continuation) {
        if (loading || !query.kind) {
            return
        }
        if (refreshing) {
            reader.reset()
            staging = null
            refreshPending = continuation
        }
        extending = continuation
        loading = true
        failure = ""
        request(continuation ? cursor : "")
    }

    function request(before, limit = 0) {
        reader.fetch(Object.assign({}, query, {
            module: "chats",
            cursor: before,
            limit: limit
        }))
    }

    /**
     * Фоновое чтение не блокирует ввод, не показывает спиннер и не стирает
     * последнюю удачную страницу. Одновременно нужна лишь одна повторная сверка.
     */
    function refresh() {
        if (!query.kind) {
            return
        }
        if (loading || refreshing) {
            refreshPending = true
            return
        }
        refreshPending = false
        staging = {
            rows: [],
            first: null,
            nextEnd: -1,
            loaded: count,
            earliest: keepPosition ? firstOffset : -1
        }
        request("")
    }

    function card(head) {
        return {
            id: head.id,
            title: head.title,
            provider: head.modelRef?.provider || "",
            modelName: head.modelRef?.model || head.model || "",
            project: head.catalogProjectId || "",
            preview: head.previewSource,
            updated: head.updatedAt,
            pinned: head.pinned,
            unread: head.unread,
            hasDraft: head.hasDraft
        }
    }

    /**
     * Сохраняем делегаты прежних карточек. Состав и порядок определяет сервер
     * с учётом поиска, фильтра, архивов и закреплённых разговоров.
     */
    function replaceList(rows) {
        for (let i = 0; i < rows.length; ++i) {
            const row = card(rows[i])
            let index = i
            while (index < count && get(index).id !== row.id) {
                ++index
            }
            if (index === count) {
                insert(i, row)
            } else {
                if (index !== i) {
                    move(index, i, 1)
                }
                set(i, row)
            }
        }
        if (count > rows.length) {
            remove(rows.length, count - rows.length)
        }
    }

    /**
     * Пока человек читает прошлые сообщения, достраиваем снимок до прежней
     * верхней границы. Курсор сервера защищает предыдущие страницы от подмены.
     */
    function stage(page) {
        const batch = staging
        const history = query.kind === "history"

        if (!batch.first) {
            batch.first = page
            if (history && window && page.window?.historyEpoch !== window.historyEpoch) {
                batch.earliest = -1
            }
            if (history && window?.baseHash && window.baseHash === page.window?.baseHash
                    && window.historyEpoch === page.window.historyEpoch) {
                chat = page.chat
                failure = ""
                loaded(false)
                return true
            }
        } else if (history && (page.window?.end !== batch.nextEnd
                || page.window?.historyEpoch !== batch.first.window?.historyEpoch
                || page.window?.baseHash !== batch.first.window?.baseHash)) {
            // Смешение поколений или пропуск порции испортит позиции сообщений.
            // Отменяем только фоновый снимок, оставляя прежнюю ленту до сверки.
            refreshFailed()
            return true
        }

        if (history) {
            batch.nextEnd = page.window?.offset
            batch.rows = Array.from(page.rows).concat(batch.rows)
        } else {
            batch.rows.push(...page.rows)
        }
        const needOlder = history ? batch.nextEnd > batch.earliest && batch.earliest >= 0
                                  : batch.rows.length < batch.loaded
        if (needOlder && page.cursor && page.rows.length) {
            // Сдвиг границы на одно сообщение не должен подтягивать ещё
            // сорок старых строк и увеличивать объём каждого нового чтения.
            request(page.cursor, history ? Math.min(40, batch.nextEnd - batch.earliest) : 0)
            return false
        }

        if (history) {
            const first = batch.first
            if (window && window.historyEpoch !== first.window?.historyEpoch) {
                clear()
            }
            window = first.window || null
            firstOffset = page.window?.offset || 0
            chat = first.chat
            projection.replace(pages, batch.rows, firstOffset)
        } else {
            updateList(batch.first)
            replaceList(batch.rows)
        }
        cursor = page.cursor || ""
        failure = ""
        loaded(false)
        return true
    }

    /**
     * Поля списка берём из последнего ответа для текущего фильтра.
     * Если ответ пришёл без summary, сохраняем прежний счётчик.
     */
    function updateList(page) {
        compactWindow = page.compactWindow || 0
        turnReady = !!page.turnReady
        inTurnReady = !!page.inTurnReady
        if (page.summary) {
            summary = page.summary
        }
    }

    /**
     * Обычная загрузка показывает запрошенную страницу сразу. Сведения о чате
     * берём только с последнего окна, старые страницы относятся к его префиксу.
     */
    function display(page) {
        if (!extending) {
            chat = page.chat || null
            window = page.window || null
            projection.first = null
            clear()
        }
        if (query.kind === "history") {
            firstOffset = page.window?.offset || 0
            projection.prepend(pages, page.rows, firstOffset)
        } else {
            updateList(page)
            for (const head of page.rows) {
                append(card(head))
            }
        }

        cursor = page.cursor || ""
        loaded(extending)
    }

    property Connections listener: Connections {
        target: pages.reader

        /**
         * Ответ для прежнего чата завершает ожидание страницы.
         * В модель попадают только данные текущего запроса.
         */
        function onReceived(page) {
            pages.loading = false
            if (!pages.query.kind || (page.chat && page.chat.id !== pages.query.chatId)) {
                pages.staging = null
                return
            }
            if (page.error === "missingChat") {
                pages.staging = null
                pages.missing(pages.query.chatId)
                return
            }
            if (page.error || !page.rows) {
                if (!pages.refreshing || !pages.count) {
                    pages.failure = page.error || "invalid"
                }
                if (pages.refreshing) {
                    pages.refreshFailed()
                }
            } else if (pages.refreshing) {
                if (!pages.stage(page)) {
                    return
                }
            } else {
                pages.display(page)
            }

            pages.staging = null
            if (pages.refreshPending) {
                pages.refresh()
            }
        }
    }
}
