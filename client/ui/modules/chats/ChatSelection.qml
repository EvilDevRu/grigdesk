import QtQuick

QtObject {
    id: selection
    required property var desk
    required property Pages pages
    required property var writer

    property var ids: new Set()
    property string anchor: ""
    readonly property int count: ids.size
    readonly property bool busy: !!batch
    property var batch: null
    property int position: 0
    property bool stopping: false
    readonly property int total: batch?.targets.length || 0

    signal removed(string id)
    signal markingUnread(string id)

    function clear() {
        ids = new Set()
        anchor = ""
    }

    /**
     * Индексы меняются при закреплении и фоновой сверке. Границы диапазона
     * находим заново в текущем порядке, не трогая предыдущие отдельные отметки.
     */
    function toggle(id, range = false) {
        if (busy || !id) {
            return
        }

        const next = new Set(ids)
        if (range && anchor) {
            const order = loadedIds()
            const start = order.indexOf(anchor)
            const end = order.indexOf(id)
            if (start >= 0 && end >= 0) {
                for (let i = Math.min(start, end); i <= Math.max(start, end); ++i) {
                    next.add(order[i])
                }
                ids = next
                return
            }
        }

        if (next.has(id)) {
            next.delete(id)
            if (anchor === id) {
                anchor = ""
            }
        } else {
            next.add(id)
            anchor = id
        }
        ids = next
    }

    /**
     * Курсор может вести ещё на тысячи чатов. Выбор всех ограничен строками,
     * которые уже есть в списке, новые порции автоматически не выделяем.
     */
    function loadedIds() {
        const order = []
        for (let i = 0; i < pages.count; ++i) {
            order.push(pages.get(i).id)
        }
        return order
    }

    function selectLoaded() {
        ids = new Set(loadedIds())
    }

    /**
     * Объекты ListModel.get нельзя хранить до подтверждения. Снимок содержит
     * только поля для меню, списка имён и условного снятия метки прочтения.
     */
    function snapshot(keys) {
        const rows = []
        for (let i = 0; i < pages.count; ++i) {
            const row = pages.get(i)
            if (keys.has(row.id)) {
                rows.push({
                    id: row.id,
                    label: desk.catalog.chatLabel(row, desk.labels.newChat),
                    project: row.project,
                    provider: row.provider,
                    modelName: row.modelName,
                    pinned: row.pinned,
                    unread: row.unread,
                    revision: row.revision
                })
            }
        }
        return rows
    }

    function working(id) {
        return desk.runningIds.has(id) || (desk.chatId === id && desk.session.working)
            || !!batch?.started.has(id)
    }

    /**
     * Во время серии запуск в другом окне может опередить снимок working=1.
     * Оставляем такой чат выделенным до следующего решения пользователя.
     */
    function markBusy(id) {
        if (batch && ids.has(id)) {
            batch.started.add(id)
        }
    }

    /**
     * Серия фиксирует адресатов до первой записи. В смешанной группе отправляем
     * только нужные изменения, чтобы не менять ревизию остальных разговоров.
     */
    function apply(rows, kind, value, group) {
        if (!rows.length) {
            return
        }
        if (desk.session.busy || busy) {
            desk.events.problem("settingsBusy", false)
            return
        }

        const field = kind === "pin" ? "pinned" : kind === "unread" ? "unread" : ""
        const targets = field ? rows.filter(row => row[field] !== value) : rows
        desk.events.problem("", false)
        position = 0
        stopping = false
        batch = {
            kind: kind,
            value: value,
            group: group,
            targets: targets,
            started: new Set(),
            failed: [],
            reason: ""
        }
        advance()
    }

    /**
     * В полёте только один запрос. Повторно проверяем занятость перед каждой
     * записью, так как ход мог начаться уже после открытия меню.
     */
    function advance() {
        const job = batch
        while (!stopping && position < job.targets.length) {
            const row = job.targets[position]
            if (!desk.connected) {
                job.reason = "offline"
                break
            }
            if ((job.kind === "archive" || job.kind === "delete") && working(row.id)) {
                job.failed.push(row.id)
                job.reason = "chatListBusy"
                ++position
                continue
            }
            if (job.kind === "unread" && job.value) {
                markingUnread(row.id)
            }

            writer.fetch({
                module: "chats",
                kind: job.kind,
                chatId: row.id,
                value: job.value,
                revision: row.revision
            })
            return
        }
        finish()
    }

    /**
     * Только подтверждённое действие меняет открытую переписку. Если пользователь
     * успел перейти в другой разговор, её содержимое и черновик остаются на месте.
     */
    function complete(page) {
        const job = batch
        if (!job) {
            return
        }

        const id = job.targets[position].id
        const confirmed = job.kind === "delete" ? page.chatId === id : page.chat?.id === id
        if (page.error || !confirmed) {
            job.reason = page.error || "invalid"
            if (!["expired", "chatListBusy"].includes(job.reason)) {
                finish()
                return
            }

            job.failed.push(id)
        } else if (job.kind === "delete") {
            removed(id)
        } else if (desk.chatId === id) {
            if (job.kind === "archive" && job.value) {
                desk.backToList()
            } else {
                desk.session.history.refresh()
            }
        }

        ++position
        advance()
    }

    /**
     * При потере связи не повторяем запись с неизвестным результатом. Оставляем
     * для проверки неудачные и ещё не начатые строки той же выборки.
     */
    function finish() {
        const job = batch
        if (job.group) {
            const pending = job.targets.slice(position).map(row => row.id)
            const remaining = new Set(job.failed.concat(pending))
            ids = new Set([...ids].filter(id => remaining.has(id)))
            anchor = ""
        }
        batch = null
        pages.refresh()

        if (job.reason) {
            desk.events.problem(job.reason, false)
        }
    }

    property Connections response: Connections {
        target: selection.writer
        function onReceived(page) {
            selection.complete(page)
        }
        function onInvalidated() {
            selection.batch = null
            selection.clear()
        }
    }
    property Connections list: Connections {
        target: selection.pages
        function onBeforeChange(change) {
            if (change === "reset") {
                selection.clear()
            }
        }
        // Фоновая сверка может убрать карточку из текущей выборки.
        // Сохраняем только отметки и якорь, которые ещё есть в списке.
        function onLoaded() {
            if (selection.count) {
                const remaining = selection.loadedIds().filter(id => selection.ids.has(id))
                selection.ids = new Set(remaining)
                if (!selection.ids.has(selection.anchor)) {
                    selection.anchor = ""
                }
            }
        }
    }
}
