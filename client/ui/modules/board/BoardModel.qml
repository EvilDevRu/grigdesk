import QtQuick
import "../../services"
import "../../theme"

QtObject {
    id: view
    required property BoardFeed feed
    required property var memory
    required property var labels
    property string search: memory.search || ""
    property string role: memory.role || "all"
    property string project: memory.project || ""
    property string status: memory.status || ""
    property string sort: memory.sort || "created"
    property bool favorites: !!memory.favorites
    property bool fresh: !!memory.fresh
    property bool overdue: !!memory.overdue
    property bool kanban: !!memory.kanban
    property bool timersOnly: false
    property var selection: memory.selection ?? null
    property string selectedKey: memory.selectedKey || ""
    property string column: memory.column || "todo"
    readonly property var selected: allTasks.find(item => item.uid === selectedKey) || null
    readonly property var chosen: feed.sources.filter(item => includes(item.id))
    readonly property bool multiple: chosen.length > 1
    readonly property bool canFilterFavorites: favorites || chosen.some(item => !!item.personal.favorites)
    readonly property bool canFilterFresh: fresh || chosen.some(item => !!item.personal.seen)
    property var batches: []
    readonly property var allTasks: [].concat(...batches.map(batch => batch.tasks))
    readonly property var tasks: allTasks.filter(item => item.roles.length)
    readonly property var choices: projects()
    readonly property string exactNumber: /^#[1-9]\d{0,18}$/.test(search.trim()) ? search.trim().slice(1) : ""
    readonly property var terms: normalize(search).trim().split(/\s+/).filter(Boolean)
    readonly property var eligible: tasks.filter(matches)
    readonly property var timerRows: allTasks.filter(tracking)
    readonly property RunStatus runStatus: RunStatus {
        labels: view.labels
    }
    readonly property bool timersIncomplete: !!feed.error
        || feed.errors.some(item => item.capabilities?.timer || item.caps.timer)
        || allTasks.some(item => item.driver.caps.timer && !item.timerKnown)
    readonly property var rows: timersOnly ? timerRows
        : eligible.filter(item => role === "all" || item.roles.includes(role)).sort(compare)
    readonly property var counts: countRoles()
    readonly property var roles: [
        {id: "all", label: labels.boardAll}, {id: "mine", label: labels.boardMine},
        {id: "review", label: labels.boardControl}, {id: "assigned", label: labels.boardAssigned},
        {id: "participant", label: labels.boardParticipant}, {id: "observer", label: labels.boardObserver}
    ]
    readonly property var lanes: [
        {id: "todo", label: labels.boardTodo, symbol: "planned", color: Skin.colors.muted},
        {id: "doing", label: labels.boardDoing, symbol: "underway", color: Skin.colors.accents[1]},
        {id: "review", label: labels.boardReview, symbol: "review", color: Skin.colors.pending},
        {id: "done", label: labels.boardCompleted, symbol: "finished", color: Skin.colors.ok},
        {id: "other", label: labels.boardOther, symbol: "info", color: Skin.colors.muted}
    ]
    readonly property bool hasOther: rows.some(task => task.lane === 4)
    readonly property var columns: hasOther ? lanes : lanes.slice(0, 4)
    readonly property var sorts: [
        {id: "created", label: labels.boardCreated}, {id: "deadline", label: labels.boardDeadlineSort},
        {id: "title", label: labels.boardTitleSort}
    ]
    readonly property int activeFilters: [!!status, favorites, fresh, overdue, !!project]
        .filter(Boolean).length
    readonly property bool filtered: !!search || role !== "all" || activeFilters > 0 || selection !== null
    readonly property string filterKey: JSON.stringify([
        search, role, project, status, sort, favorites, fresh, overdue, selection, timersOnly
    ])

    // У строки и выборки из шапки один допуск. Сам по себе статус
    // «В работе» не означает, что трекер подтвердил запущенный таймер.
    function tracking(item) {
        return !!(item.driver.caps.timer && !item.driver.error && item.driver.source
            && item.timerKnown && item.running)
    }

    // Ключ без владельца допустим для показа строки, но не для связи
    // с запуском. Обновление индекса затрагивает только видимые подписи.
    function runFor(item) {
        return item.driver.source && !item.driver.error
            ? runStatus.summary(feed.runs.byTask[item.uid]) : null
    }

    function remember() {
        Object.assign(memory, {
            search,
            role,
            project,
            status,
            sort,
            favorites,
            fresh,
            overdue,
            kanban,
            selection,
            selectedKey,
            column
        })
    }

    // Сброс снимает ограничения выдачи, сохраняя сортировку и способ
    // отображения. Это же действие возвращает скрытые подключения.
    function resetFilters() {
        search = ""
        role = "all"
        project = ""
        status = ""
        selection = null
        favorites = false
        fresh = false
        overdue = false
    }

    // null означает весь каталог, в том числе будущие подключения.
    // Явно пустой выбор не должен внезапно открыть чужие задачи.
    function includes(id) {
        return selection === null || selection.includes(id)
    }

    // При исключении доски закрываем её карточку и проверяем,
    // доступен ли ещё выбранный проект в оставшейся выдаче.
    function toggleSource(id) {
        const ids = chosen.map(item => item.id)
        selection = includes(id) ? ids.filter(key => key !== id) : ids.concat([id])
        if (selection.length === feed.sources.length) {
            selection = null
        }
        if (selected && !includes(selected.driver.id)) {
            selectedKey = ""
        }
        if (project && !choices.some(option => option.id === project)) {
            project = ""
        }
    }

    // Доски разных трекеров могут содержать одноимённые проекты.
    // Идентификатор фильтра всегда включает владельца проекта.
    function projects() {
        const groups = new Map()
        for (const row of tasks) {
            if (includes(row.driver.id) && row.projectKey && !groups.has(row.projectKey)) {
                const suffix = multiple ? " · " + row.driver.name : ""
                groups.set(row.projectKey, {id: row.projectKey, label: row.project + suffix})
            }
        }
        const items = Array.from(groups.values()).sort((a, b) => a.label.localeCompare(b.label))
        return [{id: "", label: labels.allProjects}].concat(items)
    }

    // Колонку задаёт только общий статус драйвера. Неизвестные этапы
    // остаются в собственной колонке, без подмены статуса задачи.
    function lane(kind) {
        switch (kind) {
        case "todo": return 0
        case "running":
        case "in_progress": return 1
        case "my_review":
        case "await_acceptance": return 2
        case "done": return 3
        default: return 4
        }
    }

    function normalize(text) {
        return text.toLowerCase().replace(/ё/g, "е").replace(/#/g, "")
    }

    // Пустой срок обычен для внешних досок. Date.parse в Qt перебирает
    // локальные форматы для пустой строки, что задерживает весь список.
    function timestamp(raw, fallback) {
        const value = raw ? Date.parse(raw) : NaN
        return Number.isFinite(value) ? value : fallback
    }

    // При создании делегатов ListView копирует вложенные поля модели.
    // Дерево задач, логотип и все личные номера оставляем в единственном
    // экземпляре в каталоге, иначе стоимость списка растёт квадратично.
    function descriptor(item) {
        return {
            id: item.id,
            index: item.index,
            name: item.name,
            generation: item.generation,
            dataRevision: item.dataRevision,
            source: item.source,
            caps: item.caps,
            error: item.error,
            hasFavorites: !!item.personal.favorites,
            hasShelf: !!item.personal.shelf
        }
    }

    // Фильтры и выбранная задача общие у таблицы, канбана и телефона.
    // Ключ каждого проекта и каждой задачи включает владельца снимка.
    function collect(item) {
        const driver = descriptor(item)
        const owner = driver.source || driver.id
        const flags = item.personal

        return item.rows.map((row, order) => {
            const group = row.groupId || row.project
            const fields = [
                row.id, row.key, row.title, row.status, row.project, row.responsible, driver.name
            ]
            return Object.assign({}, row, {
                driver,
                roles: row.roles || [],
                uid: owner + ":" + row.id,
                ref: row.key || "#" + row.id,
                order,
                projectKey: row.project ? JSON.stringify([owner, group]) : "",
                lane: lane(row.kind),
                haystack: normalize(fields.join(" ")),
                createdStamp: timestamp(row.created, 0),
                dueStamp: timestamp(row.deadline, Infinity),
                favorite: !!flags.favorites?.ids[row.id],
                fresh: !!flags.seen && !flags.seen.ids[row.id],
                shelved: !!flags.shelf?.ids[row.id]
            })
        })
    }

    // Метки загрузки и время проверки меняются независимо от данных.
    // Повторно разбираем даты, роли и поисковый текст только у новой ветки.
    function projectSources() {
        const fields = ["id", "name", "generation", "dataRevision", "source", "error", "caps",
            "rows", "personal"]
        const next = feed.sources.map((item, index) => {
            const cached = batches[index]
            if (cached && fields.every(key => item[key] === cached.source[key])) {
                return cached
            }
            return {
                source: item,
                tasks: collect(item)
            }
        })

        if (next.length !== batches.length || next.some((batch, index) => batch !== batches[index])) {
            batches = next
        }
    }

    Component.onCompleted: projectSources()
    property Connections listener: Connections {
        target: view.feed
        function onSourcesChanged() {
            view.projectSources()
        }
    }

    // Фильтры применяются до подсчёта ролей для обеих форм доски.
    // Условия пересекаются, каждое слово ищем по всем видимым полям.
    function matches(item) {
        return includes(item.driver.id) && (!project || item.projectKey === project)
            && (!status || lanes[item.lane].id === status)
            && (!favorites || item.favorite) && (!fresh || item.fresh)
            && (!overdue || item.overdue)
            && (exactNumber ? item.id === exactNumber : terms.every(term => item.haystack.includes(term)))
    }

    // Сортировка QML не сохраняет порядок равных элементов. При совпадении
    // значений используем исходную позицию в объединённом каталоге.
    function compare(a, b) {
        if (sort === "title") {
            return a.title.localeCompare(b.title) || a.driver.index - b.driver.index || a.order - b.order
        }
        if (sort === "deadline" && a.dueStamp !== b.dueStamp) {
            return a.dueStamp - b.dueStamp
        }
        return b.createdStamp - a.createdStamp || a.driver.index - b.driver.index || a.order - b.order
    }

    // Счётчики относятся ко всей отфильтрованной выдаче до выбора
    // конкретной роли. Две роли одной задачи не удваивают вклад во «Все».
    function countRoles() {
        const map = {all: eligible.length, mine: 0, review: 0, assigned: 0, participant: 0, observer: 0}
        for (const item of eligible) {
            for (const name of item.roles) {
                ++map[name]
            }
        }
        return map
    }

    // Время последней удачной загрузки относится к одному источнику.
    // Не выдаём старый снимок отключённого пакета за свежие данные.
    function sourceHint(item) {
        if (item.loading && (!feed.background || !item.updated)) {
            return labels.loading
        }
        if (item.error) {
            return item.updated ? labels.boardSnapshot + " " + Format.time(item.updated)
                : labels[feed.writer.reason(item.error)] || labels.offline
        }
        return item.source ? labels.boardUpdated + " " + Format.time(item.updated) : labels.boardReadOnly
    }

    // Календарная дата Jira приходит как полночь UTC. Не сдвигаем её
    // в соседний день и не показываем придуманное время исполнения.
    function due(item, today) {
        const raw = item.deadline
        if (!raw) {
            return {text: "", color: Skin.colors.muted}
        }

        const dayOnly = /^\d{4}-\d\d-\d\d(?:T00:00:00(?:\.000)?Z)?$/.test(raw)
        const stamp = new Date(dayOnly ? raw.slice(0, 10) + "T12:00:00" : raw)
        if (Number.isNaN(stamp.getTime())) {
            return {text: "", color: Skin.colors.muted}
        }
        const next = new Date(today)
        next.setDate(next.getDate() + 1)
        const same = Format.sameDate(stamp, today)
        const day = same ? labels.today : Format.sameDate(stamp, next) ? labels.boardTomorrow
            : Format.day(stamp, today) === "yesterday" ? labels.yesterday : Format.date(stamp, true)
        const time = dayOnly ? "" : ", " + Format.time(stamp)
        const ink = item.overdue ? Skin.colors.warn : same ? Skin.colors.pending : Skin.colors.soft
        return {text: day + time, color: ink}
    }
}
