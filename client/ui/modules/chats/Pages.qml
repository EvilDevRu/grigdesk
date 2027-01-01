import QtQuick
import "../../services"

ListModel {
    id: pages
    required property var reader
    property HistoryProjection projection: HistoryProjection {
        remembered: pages.openedRuns
    }
    property var query: ({})
    property var chat: null
    property int compactWindow: 0
    property bool turnReady: false
    property bool optionsReady: false
    property bool inTurnReady: false
    property var summary: ({})
    property date today: new Date()
    // Вставки поверх снимка не должны увеличивать число страниц при следующей сверке.
    property int localCards: 0
    property string cursor: ""
    property string failure: ""
    property bool loading: false
    property bool extending: false
    property bool initialList: false
    property bool retried: false

    property bool keepPosition: false
    property int firstOffset: 0
    property var window: null
    property var staging: null
    property bool refreshPending: false
    property var openedRuns: ({})
    // Раскрытые диффы действий того же запуска: живая строка и сохранённый
    // ответ — разные экземпляры MessageProgress, поэтому состояние живёт здесь.
    property var diffRuns: ({})
    readonly property bool refreshing: !!staging

    signal loaded(bool continuation, bool rowsChanged)
    signal missing(string id)
    signal refreshFailed()
    // Уходит до изменения модели: prepend — порция ранних строк, replace —
    // фоновый снимок, reset — пустая лента. Слушник успевает запомнить позицию.
    signal beforeChange(string change)

    /**
     * Сохраняем отдельные совпадения исходных реплик и действий даже после
     * сворачивания в общий ответ. Индексы действуют до следующей загрузки.
     * Имя файла и команда из строки действия ищутся наравне с именем инструмента.
     */
    function matches(needle, labels) {
        const found = []
        const contains = text => text.toLowerCase().includes(needle)
        for (let i = 0; i < count; ++i) {
            const row = get(i)
            for (let j = 0; j < row.progress.count; ++j) {
                const step = row.progress.get(j)
                const label = labels && !step.explanation && !step.user
                    ? projection.action(step.title, step.detail, labels, step.changeKind) : step.detail

                if (contains(step.title) || contains(label || "")
                        || matchesFile(step.attachments, contains)) {
                    found.push({
                        index: i,
                        step: j,
                        stepKey: step.searchKey
                    })
                }
            }

            if (contains(row.text) || matchesFile(row.files, contains)) {
                found.push({
                    index: i,
                    step: -1,
                    stepKey: ""
                })
            }
        }
        return found
    }

    /**
     * Вложения видны как у отдельной реплики, так и у уточнения среди шагов.
     * Несколько подходящих имён дают одно совпадение в пределах сообщения.
     */
    function matchesFile(files, contains) {
        for (let j = 0; j < files.count; ++j) {
            if (contains(files.get(j).fileName)) {
                return true
            }
        }

        return false
    }

    /**
     * Смена области отменяет даже отложенный результат предыдущей страницы.
     * Пустой запрос оставляет ленту закрытой, не читая историю в фоне.
     */
    function reset(params) {
        beforeChange("reset")
        listRetry.stop()
        retried = false
        reader.reset()
        staging = null
        refreshPending = false
        projection.reset()
        openedRuns = ({})
        diffRuns = ({})
        window = null
        firstOffset = 0
        chat = null
        localCards = 0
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
     * Раскрытие хода переживает обновление ленты и переход из живой строки
     * в сохранённый ответ. Карта живёт в пределах открытого разговора.
     */
    function rememberOpened(runId, value) {
        if (!runId) {
            return
        }
        const next = Object.assign({}, openedRuns)
        next[runId] = !!value
        openedRuns = next
    }

    /**
     * Раскрытие диффа одного действия переживает завершение хода и переход
     * живой строки в сохранённый ответ. Ключ вызова внутри запуска устойчив.
     */
    function rememberDiff(runId, key, value) {
        if (!runId || !key) {
            return
        }
        const runs = Object.assign({}, diffRuns)
        const diffs = Object.assign({}, runs[runId])
        diffs[key] = !!value
        runs[runId] = diffs
        diffRuns = runs
    }

    function retry() {
        fetch(failure !== "expired" && extending)
    }

    /**
     * Курсор обновляется только после успешного чтения. Повтор продолжения
     * использует прежнее значение и сохраняет уже показанные строки. Без курсора
     * продолжения нет: пустой запрос повторил бы последнее окно.
     */
    function fetch(continuation) {
        if (loading || !query.kind || continuation && !cursor) {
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
            loaded: count - localCards,
            earliest: keepPosition ? firstOffset : -1
        }
        request("")
    }

    // В полночь группы меняются и без ответа сервера. В переписке
    // даты по-прежнему вычисляют сами строки сообщений.
    onTodayChanged: {
        if (query.kind !== "list") {
            return
        }

        for (let i = 0; i < count; ++i) {
            const row = get(i)
            if (!row.pinned) {
                setProperty(i, "groupName", Format.day(row.updated, today))
            }
        }
    }

    function card(head) {
        return {
            id: head.id,
            title: head.title,
            taskId: String(head.taskId ?? ""),
            provider: head.modelRef?.provider || "",
            modelName: head.modelRef?.model || head.model || "",
            project: head.catalogProjectId || "",
            preview: head.previewSource,
            interrupted: !!head.interrupted,
            updated: head.updatedAt,
            groupName: head.pinned ? "pinned" : Format.day(head.updatedAt, today),
            revision: head.revision || 0,
            pinned: head.pinned,
            unread: head.unread
        }
    }

    /**
     * Новый чат без закрепления и запросов идёт после обеих приоритетных групп.
     * При равном времени порядок ключей тот же, что в compareChatListRows.
     */
    function addCreated(head, waitingIds) {
        if (loading || refreshing || failure || head.archived || head.revision !== 1) {
            // Снимок в пути может предшествовать записи. После него нужна свежая сверка.
            refresh()

            return
        }

        let position = count

        for (let i = 0; i < count; ++i) {
            const row = get(i)

            if (row.id === head.id) {
                return
            }

            if (position === count && !row.pinned && !waitingIds.has(row.id)
                    && (row.updated < head.updatedAt
                        || row.updated === head.updatedAt && row.id.localeCompare(head.id) > 0)) {
                position = i
            }
        }

        // Курсор продолжает прежний снимок. Последняя показанная строка
        // в следующую порцию не войдёт, поэтому её нельзя вытеснять.
        const active = summary.active ?? count

        insert(position, card(head))
        ++localCards
        summary = Object.assign({}, summary, {active: active + 1})
    }

    /**
     * Сохраняем делегаты прежних карточек. Состав и порядок определяет сервер
     * с учётом поиска, фильтра, архивов и закреплённых разговоров.
     */
    function replaceList(rows) {
        localCards = 0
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
     * Фоновая сверка не подтверждает успешную догрузку. Пока у того же
     * поколения остаётся курсор, сохраняем ошибку для явного повтора.
     */
    function finishRefresh(rowsChanged, sameEpoch) {
        if (!sameEpoch || !extending || !cursor || !count) {
            failure = ""
        }
        loaded(false, rowsChanged)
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
                finishRefresh(false, true)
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

        const sameEpoch = history && window?.historyEpoch === batch.first.window?.historyEpoch
        if (history) {
            const first = batch.first
            beforeChange(sameEpoch ? "replace" : "reset")
            if (!sameEpoch) {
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
        finishRefresh(true, sameEpoch)
        return true
    }

    /**
     * Поля списка берём из последнего ответа для текущего фильтра.
     * Если ответ пришёл без summary, сохраняем прежний счётчик.
     */
    function updateList(page) {
        compactWindow = page.compactWindow || 0
        turnReady = !!page.turnReady
        optionsReady = !!page.optionsReady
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
        if (extending && window && page.window && page.window.historyEpoch !== window.historyEpoch) {
            // Курсор устарел после очистки истории: страницы разных поколений не склеиваем.
            failure = "expired"
            return
        }
        beforeChange(extending ? "prepend" : "reset")

        if (!extending) {
            chat = page.chat || null
            window = page.window || null
            projection.reset()
            localCards = 0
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
        loaded(extending, true)
    }

    // Пока нет первого снимка, один сетевой сбой оставляет статус загрузки.
    // Повтор уже увидит изменения, накопившиеся до отправки запроса.
    property Timer listRetry: Timer {
        interval: 700
        onTriggered: {
            pages.refreshPending = false
            pages.request("")
        }
    }

    property Connections listener: Connections {
        target: pages.reader

        /**
         * Ответ для прежнего чата завершает ожидание страницы.
         * В модель попадают только данные текущего запроса.
         */
        function onReceived(page) {
            if (pages.initialList && pages.loading && !pages.retried && page.error === "offline") {
                pages.retried = true
                pages.listRetry.start()

                return
            }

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
