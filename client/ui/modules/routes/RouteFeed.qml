import QtQuick

// Для карточки сначала читаем условия запуска, затем связываем схему
// с их catalogHash. Свободный просмотр всегда начинает с текущего каталога.
QtObject {
    id: feed
    required property var host
    required property var session
    required property var view
    required property var memory
    readonly property var desk: host.nav.desk
    readonly property var labels: host.nav.labels
    readonly property var reader: host.reader
    readonly property var watcher: desk.readers.routeWatch
    readonly property var catalog: desk.catalog
    readonly property bool demo: !desk.localMode
    readonly property bool busy: !!pending || session.running
    readonly property bool canWrite: !!book && !stale && !busy && desk.connected && !error
    readonly property bool editing: !!book?.draft
    readonly property bool preview: !!task && !!options?.expectedLaunch && !editing
    readonly property var projects: (task && options?.profiles?.length
        ? options.profiles : catalog.projects.map(item => item.id)).map(id => ({
            id,
            label: catalog.project(id)?.title || id
        }))
    readonly property var receipt: session.receipts.get(profile) || null
    readonly property var request: session.draftReady?.profile === profile ? session.draftReady : null
    property string profile: ""
    property var task: null
    property bool direct: false
    property var origin: null
    property var options: null
    property var book: null
    property var environment: null
    property var pending: null
    property string problem: ""
    property string error: ""
    property string notice: ""
    property bool stale: false
    property bool active: false
    property string draft: ""
    property var follow: null
    // PageReader выбрасывает готовый ответ, если к его завершению уже
    // поставлен отложенный запрос. Пока watch выполняется, второй не ставим:
    // событие придёт в текущем ответе, а подписку возобновит таймер.
    property bool watching: false
    // Событие, пришедшее во время чтения карты, обрабатываем после ответа:
    // сервер мог собрать карту раньше изменения.
    property bool missed: false
    signal show(string screen)
    signal loaded()
    signal published()
    signal clarified()
    signal launched(var query, var reply)

    function message(reply) {
        return reply.message || labels[reply.error] || labels.routeUnavailable
    }

    // Не показываем проект с другого компьютера, даже если его имя
    // сохранилось в памяти вкладки. Из задачи профиль определяет сервер.
    function begin() {
        active = true
        origin = null
        task = session.task
        if (task) {
            session.task = null
            select(session.profile, session.preferred, true)
        } else if (projects.length) {
            const saved = projects.find(item => item.id === memory.profile)
            select(saved?.id || projects[0].id, saved ? memory.route || "" : "")
        }
        if (session.result) {
            const result = session.result
            written(result.query, result.reply)
        }
    }

    function stopWatching() {
        watcher.reset()
        watching = false
        again.stop()
    }

    // Без карты проекта прежние данные и подписка недействительны.
    // Адрес запроса сохраняется, чтобы после обновления сервера работал повтор.
    function clearCatalog() {
        stopWatching()
        book = null
        environment = null
        options = null
        missed = false
        stale = false
        view.search = ""
    }

    function close() {
        active = false
        stopWatching()
        reader.reset()
        pending = null
        if (!task && !origin) {
            memory.profile = profile
            memory.route = view.route
        }
        memory.lines = view.lines
        memory.returns = view.returns
    }

    // Сброс происходит до отправки запроса. Поздний ответ с прошлого
    // профиля не может разрешить запись или подменить выбранный маршрут.
    function select(id, route = "", launch = false) {
        direct = launch
        clearCatalog()
        reader.reset()
        pending = null
        profile = id
        draft = ""
        follow = null
        view.choice = route
        view.focus = ""
        notice = ""
        show("")
        reload()
    }

    // Состояние предыдущего компьютера не восстанавливается после смены
    // порта, в том числе при совпадении имён профилей и идентификаторов.
    function resetConnection() {
        active = false
        clearCatalog()
        reader.reset()
        pending = null
        task = null
        direct = false
        origin = null
        profile = ""
        draft = ""
        follow = null
        error = ""
        notice = ""
        problem = ""
        view.choice = ""
        view.focus = ""
        memory.profile = ""
        memory.route = ""
        show("")
        active = true
    }

    function send(fields) {
        reader.reset()
        pending = Object.assign({module: "routes", profile}, fields)
        reader.fetch(pending)
    }

    function reload() {
        error = ""
        stale = false
        problem = ""
        missed = false
        if (!active || !desk.connected) {
            error = labels.offline
        } else if (task) {
            send({kind: "options", task})
        } else if (profile) {
            read()
        }
    }

    function read() {
        send({
            kind: "list",
            draft,
            catalog: preview ? options.catalogHash : "",
            task: preview ? task : null
        })
    }

    function open(id) {
        direct = false
        view.choice = id
        view.focus = ""
        show("")
    }

    // Для создания маршрута снимаем привязку к версии опубликованного
    // каталога. Адрес исходной задачи остаётся только в памяти этой страницы.
    function enterCatalog() {
        origin = task
        task = null
        options = null
        select(profile, view.route)
    }

    // Снова запрашиваем условия исходной задачи. Даже сразу после публикации
    // выбор маршрута может измениться, а запуск по-прежнему требует подтверждения.
    function resumeTask(id = profile, route = view.route) {
        task = origin
        origin = null
        select(id, route)
    }

    function changeDraft(id) {
        if (busy) {
            return
        }
        draft = id
        follow = null
        view.focus = ""
        view.search = ""
        show("")
        reload()
    }

    function publish() {
        if (canWrite && book.review && !receipt) {
            session.submit({profile, kind: "publish", draft, review: book.review})
        }
    }

    // Результат отправки нельзя связывать с чужой карточкой или
    // входом в другой проект. Сохранённая квитанция доступна в сессии.
    function written(query, reply) {
        if (!active) {
            return
        }
        session.result = null
        if (query.kind === "launch" && (!task || query.task.source !== task.source
                || query.task.id !== task.id || query.profile !== profile)) {
            if (!reply.error && !task) {
                notice = "#" + query.task.id + " · " + labels.routeSeePipeline
            }
            return
        }
        if (query.kind !== "launch" && (query.profile !== profile || !!task)) {
            return
        }
        if (reply.error) {
            notice = message(reply)
            stale = query.kind !== "receipt"
            return
        }
        if (query.kind === "launch") {
            launched(query, reply)
        } else if (reply.result === "committed") {
            if (origin) {
                resumeTask()
            } else {
                select(profile, view.route)
            }
            published()
        }
    }

    // Ответ агента не является документом. Выбираем проект и получаем
    // актуальную версию черновика штатным API вместе с проверкой движка.
    function afterAgent() {
        if (!active || !request || preview || busy) {
            return
        }
        follow = request
        session.draftReady = null
        reload()
    }

    // Уточнение без правки оставляет открытым диалог и выбранную
    // версию. На схему переходим лишь после изменения ревизии на сервере.
    function nextDraft(latest) {
        if (!follow) {
            return false
        }
        const previous = follow.request?.before
        follow = null
        if (!latest || (previous?.id === latest.id && previous.revision === latest.revision)) {
            clarified()
            subscribe()
            return true
        }
        notice = ""
        view.focus = ""
        view.search = ""
        if (draft === latest.id && book.draft?.revision === latest.revision) {
            return false
        }
        draft = latest.id
        read()
        return true
    }

    // Подсказка применяется лишь к разрешённым маршрутам этой версии.
    // При отсутствии каталога человек может перейти к созданию первого.
    function applyOptions(value) {
        profile = value.profile
        options = value
        if (value.error === "no_catalog" && !value.onConveyor && !value.running && !value.readOnly) {
            enterCatalog()
            return
        }
        if (!preview) {
            error = value.onConveyor || value.running ? labels.routeOnPipeline
                : value.message || labels.routeNotReady
            loaded()
            return
        }
        if (!value.routes.includes(view.choice)) {
            view.choice = session.suggestion(task, value)
        }
        read()
    }

    function applyBook(reply) {
        book = reply.book
        environment = reply.environment || null
        problem = reply.result ? reply.message || labels[reply.result] || labels.routeCheckFailed : ""
        draft = book.draft?.id || ""
        if (nextDraft(book.latest)) {
            return
        }
        if (preview && (!options.routes.includes(view.choice)
                || !view.rows.some(row => row.id === view.choice))) {
            error = labels.routeChanged
            loaded()
            return
        }
        if (editing && !view.focus) {
            const change = view.changes.find(diff => view.rows.some(item => item.id === diff.id))
            view.choice = change?.id || view.route
            view.focus = view.nodes.find(node => change?.added?.includes(node.origin))?.id || ""
        } else {
            view.choice = view.route
        }
        loaded()
        if (direct && preview) {
            show("setup")
        }
        if (missed) {
            missed = false
            if (editing || preview) {
                stale = true
            } else {
                read()
                return
            }
        }
        subscribe()
        if (request) {
            Qt.callLater(afterAgent)
        }
    }

    function subscribe() {
        if (active && !demo && profile && desk.connected && book && !watching) {
            watching = true
            watcher.fetch({module: "routes", kind: "watch", profile})
        }
    }

    onProjectsChanged: {
        if (active && !profile && !task && projects.length && !busy) {
            select(projects[0].id)
        }
    }
    onRequestChanged: {
        if (active && request) {
            Qt.callLater(afterAgent)
        }
    }
    property Connections response: Connections {
        target: feed.reader
        function onReceived(reply) {
            const query = feed.pending
            feed.pending = null
            if (!feed.active || !query) {
                return
            }
            if (reply.error) {
                feed.error = feed.message(reply)
                feed.follow = null
                if (reply.error === "routeOldServer") {
                    feed.clearCatalog()
                    feed.show("")
                }
                return
            }
            if (query.kind === "options") {
                feed.applyOptions(reply.options)
            } else {
                feed.applyBook(reply)
            }
        }
    }
    property Connections results: Connections {
        target: feed.session
        function onReceived(query, reply) {
            feed.written(query, reply)
        }
    }
    property Connections updates: Connections {
        target: feed.watcher
        function onReceived(reply) {
            feed.watching = false
            if (!feed.active || feed.demo || !feed.profile) {
                return
            }
            const affects = reply.event !== "routes-draft-changed" || !feed.preview
            const event = reply.event && reply.event !== "refresh" && affects
            if (event && feed.busy) {
                feed.missed = true
            } else if (event) {
                if (feed.editing || feed.preview) {
                    feed.stale = true
                } else {
                    feed.read()
                    return
                }
            }
            feed.again.interval = reply.error ? 5000 : 350
            feed.again.restart()
        }
    }
    property Timer again: Timer {
        onTriggered: feed.subscribe()
    }
    property Connections status: Connections {
        target: feed.desk
        function onConnectedChanged() {
            if (feed.active && feed.desk.connected) {
                feed.reload()
            }
        }
    }
}
