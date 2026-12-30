pragma ComponentBehavior: Bound
import QtQuick

QtObject {
    id: pages
    required property var db
    property var items: []
    property int current: -1
    property int serial: 0
    property bool switching: false
    property int last: -1
    readonly property bool locked: !!db.queryId || db.busy
    readonly property bool sql: current >= 0 && !items[current]?.table
    readonly property bool active: current >= 0
    readonly property bool canPage: db.mode === "data" && db.engine(db.session?.engine)?.capabilities.browse
        === "tables"

    property string needle: ""
    property string whereText: ""
    property string condition: ""
    property int limit: 100
    property int offset: 0
    property var earlier: []
    property real scrollX: 0
    property real scrollY: 0
    property real textX: 0
    property real textY: 0
    property int sortBy: -1
    property bool ascending: true
    property bool asText: false
    property bool inspecting: false
    property var cell: null
    property int editorHeight: 0
    property bool collapsed: false
    property int elapsed: 0
    property bool properties: false

    signal capturePosition()
    signal restored()
    signal focusEditor()

    /**
     * Сохраняем состояние в памяти сессии, не в настройках панели.
     * Результат ограничен сервером, при смене вкладки запрос не повторяется.
     */
    function snapshot() {
        capturePosition()
        return {
            table: db.table,
            mode: db.mode,
            statement: db.statement,
            preview: db.preview,
            result: db.result,
            cancelled: db.cancelled,
            needle: needle,
            whereText: whereText,
            condition: condition,
            limit: limit,
            offset: offset,
            earlier: earlier,
            scrollX: scrollX,
            scrollY: scrollY,
            textX: textX,
            textY: textY,
            sortBy: sortBy,
            ascending: ascending,
            asText: asText,
            inspecting: inspecting,
            cell: cell,
            editorHeight: editorHeight,
            collapsed: collapsed,
            elapsed: elapsed,
            properties: properties
        }
    }

    /**
     * На время смены документа изменения полей и полос прокрутки от модели
     * не записываются обратно. Восстановление позиции завершает представление.
     */
    function restore(page) {
        switching = true
        db.mode = page.mode || "schema"
        db.table = page.table || ""
        db.statement = page.statement || ""
        db.preview = page.preview || ""
        db.result = page.result || null
        db.cancelled = !!page.cancelled
        needle = page.needle || ""
        whereText = page.whereText || ""
        condition = page.condition || ""
        limit = page.limit || 100
        offset = page.offset || 0
        earlier = page.earlier || []
        sortBy = page.sortBy ?? -1
        ascending = page.ascending !== false
        asText = !!page.asText
        inspecting = !!page.inspecting
        cell = page.cell || null
        editorHeight = page.editorHeight || 0
        collapsed = !!page.collapsed
        elapsed = page.elapsed || 0
        properties = !!page.properties
        scrollX = page.scrollX || 0
        scrollY = page.scrollY || 0
        textX = page.textX || 0
        textY = page.textY || 0
        switching = false
        restored()
    }

    // Сброс результата относится только к повторному запуску текущей
    // вкладки. Применённый WHERE хранится отдельно от локального поиска.
    function clearSelection() {
        needle = ""
        sortBy = -1
        ascending = true
        cell = null
        inspecting = false
        scrollX = 0
        scrollY = 0
        textX = 0
        textY = 0
        elapsed = 0
    }

    // Снимки содержат реальные строки БД. Закрытие сессии освобождает
    // все вкладки, включая последнюю скрытую на узком экране.
    function clear() {
        items = []
        current = -1
        last = -1
        serial = 0
        restore({})
    }

    function save() {
        if (active && items[current]) {
            items[current].page = snapshot()
        }
    }

    /**
     * Переход на уже открытый объект сохраняет текст и выделение.
     * Узкий список использует индекс -1 и помнит последнюю вкладку.
     */
    function select(index) {
        if (locked || index === current || index < -1 || index >= items.length) {
            return
        }
        save()
        if (index < 0) {
            last = current
        }
        current = index
        db.error = ""
        db.message = ""
        db.editNotice = ""
        restore(items[index]?.page || {})
    }

    // Закрытие соседней вкладки не меняет редактор. Снимок закрытого
    // документа перестаёт удерживать выборку и текст сразу после удаления.
    function close(index) {
        if (locked || !items[index]) {
            return
        }
        const selected = index === current
        items = items.filter((_, n) => n !== index)
        if (last === index) {
            last = -1
        } else if (index < last) {
            last--
        }
        if (selected) {
            db.error = ""
            db.message = ""
            db.editNotice = ""
            current = Math.min(index, items.length - 1)
            restore(items[current]?.page || {})
        } else if (index < current) {
            current--
        }
    }

    // У каждой таблицы свой документ. Сохраняем ручной черновик при
    // первом просмотре соседней таблицы, как в прежней общей консоли.
    function openTable(name) {
        if (locked || !db.session || !name) {
            return
        }
        const found = items.findIndex(tab => tab.table === name)
        if (found >= 0) {
            select(found)
            return
        }
        const draft = db.table && db.statement !== db.preview ? db.statement : ""
        items = items.concat([{
            title: name,
            table: name,
            page: {
                table: name,
                mode: "data",
                statement: draft
            }
        }])
        select(items.length - 1)
        db.run("data", name)
    }

    /**
     * Перенос в SQL копирует уже полученные строки и именно запущенную
     * команду. Новый запрос уходит только по кнопке выполнения.
     */
    function openSql(copy = false, draft = "") {
        if (locked || !db.session) {
            return
        }
        const name = copy && db.table ? " · " + db.table : " " + (++serial)
        const label = db.engine(db.session.engine)?.capabilities.browse === "tables"
            ? db.labels.dbSql : db.labels.dbCommand
        const data = copy ? snapshot() : {}
        const page = Object.assign(data, {
            table: "",
            mode: "console",
            statement: copy ? db.preview : draft,
            preview: "",
            properties: false,
            collapsed: false
        })
        items = items.concat([{
            title: label + name,
            table: "",
            page: page
        }])
        select(items.length - 1)
        focusEditor()
    }

    // На телефоне кнопка консоли после возврата к списку открывает прежний
    // SQL. Плюс на полосе вкладок всегда создаёт новый документ.
    function resume() {
        if (last >= 0 && items[last] && !items[last].table) {
            select(last)
            focusEditor()
        } else {
            openSql()
        }
    }
}
