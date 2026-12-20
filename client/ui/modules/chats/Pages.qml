import QtQuick

ListModel {
    id: pages
    required property var reader
    property var query: ({})
    property var chat: null
    property int compactWindow: 0
    property bool turnReady: false
    property var summary: ({})
    property string cursor: ""
    property string failure: ""
    property bool loading: false
    property bool extending: false

    signal loaded(bool continuation)

    /**
     * Смена области отменяет даже отложенный результат предыдущей страницы.
     * Пустой запрос оставляет ленту закрытой, не читая историю в фоне.
     */
    function reset(params) {
        reader.reset()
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
        extending = continuation
        loading = true
        failure = ""
        reader.fetch(Object.assign({}, query, {
            module: "chats",
            cursor: continuation ? cursor : ""
        }))
    }

    property Connections listener: Connections {
        target: pages.reader
        function onReceived(page) {
            pages.loading = false
            if (page.error || !page.rows) {
                pages.failure = page.error || "invalid"
                return
            }

            if (pages.query.kind === "list") {
                pages.compactWindow = page.compactWindow || 0
                pages.turnReady = !!page.turnReady
            }
            if (page.summary) {
                pages.summary = page.summary
            }
            if (!pages.extending) {
                pages.chat = page.chat || null
                pages.clear()
            }
            if (pages.query.kind === "history") {
                if (page.rows.length) {
                    pages.insert(0, Array.from(page.rows))
                }
            } else {
                for (const head of page.rows) {
                    pages.append({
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
                    })
                }
            }

            pages.cursor = page.cursor
            pages.loaded(pages.extending)
        }
    }
}
