import QtQuick

QtObject {
    id: model

    required property var rows
    required property var catalog
    required property var memory
    required property var labels
    property string search: memory.search || ""
    property string project: memory.project || ""
    property string group: memory.group || "all"
    property bool recent: memory.recent ?? true
    property string choice: memory.choice || ""
    property bool opened: memory.opened || false
    property bool fromStand: !!memory.fromStand
    property bool hideQueue: !!memory.hideQueue
    property bool showModels: memory.showModels ?? true

    readonly property var groups: ["waiting", "stopped", "running", "finished"]
    readonly property var projects: choices()
    readonly property var buckets: filter()
    readonly property var visible: group === "all"
        ? groups.reduce((items, name) => items.concat(buckets[name]), []) : buckets[group]
    readonly property var preferred: visible.find(item => key(item) === choice) || null
    readonly property var selected: preferred || (fromStand ? null : visible[0] || null)
    readonly property bool filtered: group !== "all" || !!search || !!project

    function key(row) {
        return row ? JSON.stringify([row.id, row.profile, row.attempt]) : ""
    }

    function projectName(id) {
        return catalog.project(id)?.title || id || labels.noProject
    }

    function count(id) {
        return id === "all" ? groups.reduce((n, name) => n + buckets[name].length, 0) : buckets[id].length
    }

    // Список проектов строим по прогонам, включая архивные профили.
    // Их отсутствие в каталоге чата не должно скрывать историю запусков.
    function choices() {
        const ids = [...new Set(rows.map(item => item.profile).filter(Boolean))]
        const items = ids.map(id => ({
            id,
            label: projectName(id)
        }))
        items.sort((a, b) => a.label.localeCompare(b.label))
        return [{
            id: "",
            label: labels.allProjects
        }].concat(items)
    }

    // Группы всегда стоят в одном порядке. Поиск ограничивает также
    // счётчики, смена направления сортировки действует внутри группы.
    function filter() {
        const needle = search.toLowerCase().trim().replace(/^#/, "")
        const result = {}
        for (const name of groups) {
            result[name] = []
        }
        for (const row of rows) {
            if (project && row.profile !== project) {
                continue
            }
            if (needle && !row.id.includes(needle) && !row.title.toLowerCase().includes(needle)) {
                continue
            }
            result[row.group]?.push(row)
        }
        for (const group of groups) {
            result[group].sort((a, b) => recent ? b.updated - a.updated : a.updated - b.updated)
        }
        return result
    }

    // При входе из стенда разрешаем обычный выбор только после совпадения
    // попытки. На телефоне при исчезновении выбранной строки открываем очередь.
    function reconcile(split) {
        if (preferred) {
            fromStand = false
        }
        if (opened && !preferred && !split) {
            opened = false
        }
    }

    // Явный сброс позволяет выбрать любую задачу, даже когда
    // попытки из карточки стенда уже нет в очереди.
    function reset(nextGroup = "all") {
        fromStand = false
        project = ""
        group = nextGroup
        search = ""
    }

    // Память принадлежит экземпляру раздела и очищается при смене сервера.
    // Черновик подтверждения и тела документов в память раздела не попадают.
    function remember() {
        Object.assign(memory, {
            hideQueue,
            showModels,
            search,
            project,
            group,
            recent,
            fromStand,
            choice: key(selected),
            opened
        })
    }
}
