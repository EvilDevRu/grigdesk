import QtQuick

QtObject {
    id: destination

    required property var readers
    required property var labels
    property var boards: []
    property string driver: ""
    property string source: ""
    property var capabilities: ({})
    property var users: []
    property var groups: []
    property string error: ""
    property bool incomplete: false
    property bool loading: false
    property var pending: []
    readonly property var board: boards.find(item => item.id === driver)
    readonly property bool writing: pending.length !== 0
    readonly property bool ready: !loading && !!source && !!capabilities.create && !!board
    readonly property bool attachments: !!capabilities.attachments
    readonly property var projects: options(groups, labels.boardNoProject)
    readonly property var people: options(users, labels.videoOwner)
    readonly property var creators: options(users.filter(user => /^[1-9]\d*$/.test(user.id)),
        labels.videoOwner)
    readonly property var roles: !capabilities.users ? [] : creators.length > 1
        ? ["responsible", "creator"] : ["responsible"]
    readonly property var priorities: [
        {
            id: "0",
            label: labels.videoLow
        },
        {
            id: "1",
            label: labels.videoNormal
        },
        {
            id: "2",
            label: labels.videoHigh
        }
    ]
    signal changed()
    signal failed(var draft)

    function options(rows, fallback) {
        const first = {
            id: "",
            label: fallback
        }
        return [first].concat(rows.map(row => ({
            id: row.id,
            label: row.name
        })))
    }

    function labelFor(rows, id) {
        return rows.find(item => item.id === id)?.label || ""
    }

    // Сброс подключения отзывает и чтения, и ответы записи. При работе
    // пользователя явная смена машины до подтверждения задачи заблокирована.
    function clear() {
        readers.videoTarget.reset()
        readers.videoWrite.reset()
        boards = []
        driver = ""
        loading = false
        pending = []
        clearOptions()
    }

    function clearOptions() {
        error = ""
        incomplete = false
        users = []
        groups = []
        source = ""
        capabilities = {}
    }

    // Данные трекеров запрашиваются только при переходе к постановке.
    // Доска по умолчанию берётся из каталога текущего сервера.
    function load() {
        if (loading || writing) {
            return
        }
        if (driver) {
            changed()
        }
        clearOptions()
        boards = []
        loading = true
        readers.videoTarget.fetch({
            module: "board",
            kind: "catalog"
        })
    }

    // Перед изменением источника очищаем назначения всех черновиков.
    // Любой ответ для предыдущего выбора отбрасывается вместе с очередью.
    function select(id) {
        if (writing) {
            return
        }
        if (driver && (id !== driver || !!source)) {
            changed()
        }
        clearOptions()
        driver = id
        if (!board || board.generation === null || board.generation === undefined) {
            loading = false
            error = "videoNoBoard"
            return
        }
        readers.videoTarget.reset()
        loading = true
        readers.videoTarget.fetch({
            module: "board",
            kind: "createOptions",
            driver: id,
            generation: board.generation
        })
    }

    // Список драйверов и справочники загружаются последовательно. Без
    // подтверждённого источника можно редактировать текст, но нельзя отправить его.
    function received(page) {
        loading = false
        if (page.error) {
            error = page.error
            return
        }
        if (!boards.length) {
            boards = Array.from(page.rows || [])
            const previous = boards.find(item => item.id === driver)
            select(previous?.id || page.default || boards[0]?.id || "")
            return
        }
        source = page.source || ""
        capabilities = page.capabilities || {}
        if (!ready) {
            error = "boardUnsupported"
            return
        }
        users = Array.from(page.users || [])
        groups = Array.from(page.groups || [])
        incomplete = !!page.unavailable?.length
    }

    // Устаревший номер не должен превратиться в пустую подпись при
    // подтверждении. При отсутствии справочника доступно только умолчание.
    function knownAssignments(draft) {
        return (!draft.group || (capabilities.projects && !!labelFor(projects, draft.group)))
            && (!draft.responsible || (capabilities.users && !!labelFor(people, draft.responsible)))
            && (!draft.creator || (capabilities.users && !!labelFor(creators, draft.creator)))
    }

    // Номер доски и поколение фиксируются вместе с содержимым. Для
    // всей пачки подтверждению подлежит каждый выбранный файл и получатель.
    function snapshot(draft) {
        if (!ready || !draft || draft.locked || !draft.title.trim() || !knownAssignments(draft)
            || (attachments && draft.includeClip && !draft.clip)) {
            return null
        }
        return {
            draft: draft,
            boardName: board.name,
            query: {
                module: "board",
                kind: "create",
                driver: driver,
                source: source,
                generation: board.generation,
                title: draft.title.trim(),
                text: draft.description,
                group: draft.group,
                meeting: draft.fields(attachments)
            }
        }
    }

    // Повторное нажатие не порождает вторую очередь. К следующему
    // черновику переходим только после подтверждения предыдущего.
    function submit(items) {
        if (!ready || writing || !items.length || items.some(item => !item || item.draft.locked
            || item.query.driver !== driver
            || item.query.source !== source || item.query.generation !== board.generation)) {
            return
        }
        pending = items.slice()
        readers.videoWrite.fetch(pending[0].query)
    }

    // При неопределённом результате посылать повтор автоматически нельзя.
    // Номер уже созданной задачи остаётся видимым и после выхода из раздела.
    function written(page) {
        if (!writing) {
            return
        }
        const item = pending[0]
        if (page.error || !page.changed || !page.id) {
            item.draft.error = page.error || "boardUnconfirmed"
            if (item.draft.error === "boardUnconfirmed") {
                item.draft.createdOn = item.boardName
            }
            pending = []
            if (page.error === "expired") {
                source = ""
                error = "expired"
            }
            failed(item.draft)
            return
        }
        item.draft.error = ""
        item.draft.createdOn = item.boardName
        item.draft.created = page.id
        pending = pending.slice(1)
        if (writing) {
            readers.videoWrite.fetch(pending[0].query)
        }
    }

    property Connections directories: Connections {
        target: destination.readers.videoTarget
        function onReceived(page) {
            destination.received(page)
        }
    }

    property Connections receipt: Connections {
        target: destination.readers.videoWrite
        function onReceived(page) {
            destination.written(page)
        }
    }
}
