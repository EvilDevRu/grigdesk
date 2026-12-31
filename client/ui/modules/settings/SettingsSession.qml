import QtQuick

QtObject {
    id: state

    required property var reader
    required property var writer
    required property var profile
    property var draft: profile.prefs
    property var edits: []
    property var pages: ({})
    property var failures: ({})
    property string error: ""
    property string refreshedPackage: ""
    // До первой загрузки пакета каталог ещё не знает isConfigured().
    // Запоминаем только идентификаторы подтверждённых форм этого окна.
    property var savedTrackers: []
    property bool saving: false
    property bool restart: false
    property bool opened: false
    property var reading: null
    property bool providersPending: false
    property var waiting: []
    property var sending: null

    readonly property bool dirty: edits.length > 0
    readonly property bool verifying: !!reading?.check
    readonly property var blocked: edits.filter(edit => edit.invalid || edit.conflict
        || storageProblem(edit.resource, edit.key))
    readonly property bool valid: blocked.length === 0

    signal saved()
    signal updated(string resource)

    // Каждое открытие привязано к одному подключению. Очереди чтения и
    // записи раздельны, устаревшие снимки не могут подтвердить новое окно.
    function start() {
        clear()
        draft = Object.assign({}, profile.prefs)
        opened = true
    }

    // Сброс прерывает подписки на результаты текущего подключения.
    // Данные машины не должны участвовать в следующем черновике.
    function clear() {
        opened = false
        reader.reset()
        writer.reset()
        edits = []
        reading = null
        providersPending = false
        waiting = []
        sending = null
        saving = false
        pages = {}
        failures = {}
        error = ""
        refreshedPackage = ""
        savedTrackers = []
        restart = false
    }

    function source(resource, id = "") {
        return id ? resource + ":" + id : resource
    }

    function ready(resource, id = "") {
        return !!pages[source(resource, id)]
    }

    function page(resource, id = "") {
        return pages[source(resource, id)] || {}
    }

    function problem(resource, id = "") {
        return failures[source(resource, id)]?.error || ""
    }

    function retry(resource, id = "") {
        const action = failures[source(resource, id)]?.action || ""

        load(resource, id, true, action)
    }

    // События каталога обновляют только ранее открытый список.
    // Сверку версий и принудительное обнаружение моделей запускает человек.
    function syncProviders() {
        if (loading("providers")) {
            providersPending = true
        } else if (ready("providers")) {
            load("providers", "", true, "sync")
        }
    }

    // После замены CLI меняется идентификатор копии. Старый снимок уже не годится
    // для следующего плана, даже если его запрос завершится после установки.
    function installationFinished() {
        if (!opened || (!loading("providers") && !ready("providers"))) {
            return
        }

        pages = Object.assign({}, pages, {providers: null})
        providersPending = false

        if (reading?.resource === "providers") {
            reading = Object.assign({}, reading, {obsolete: true})
        } else {
            load("providers", "", true, "sync")
        }
    }

    function loading(resource, id = "") {
        const name = source(resource, id)
        return reading?.name === name || waiting.some(job => job.name === name)
    }

    /**
     * PageReader схлопывает промежуточные вызовы. Последовательно читаем
     * независимые ресурсы, повторный вход переиспользует готовую страницу.
     */
    function load(resource, id = "", refresh = false, action = "") {
        // После установки запрос можно поставить в очередь сохранения.
        // readNext отправит его только по завершении записи.
        const queueSync = resource === "providers" && action === "sync"
        if (!opened || (saving && !queueSync) || !resource || resource === "device" || loading(resource, id)) {
            return
        }
        const name = source(resource, id)
        if (!refresh && (pages[name] || failures[name])) {
            return
        }

        failures = Object.assign({}, failures, {[name]: ""})
        waiting = waiting.concat([{
            name,
            resource,
            id,
            refresh,
            action
        }])
        readNext()
    }

    // Один канал чтения обслуживает все страницы. Адрес текущего запроса
    // хранится до ответа и не зависит от того, где пользователь сейчас.
    function readNext() {
        if (reading || !waiting.length || saving) {
            return
        }
        reading = waiting[0]
        waiting = waiting.slice(1)
        reader.fetch({
            module: "settings",
            kind: "read",
            resource: reading.resource,
            id: reading.id,
            action: reading.action || (reading.refresh ? "refresh" : "")
        })
    }

    // Составные значения приходят из Go с другим порядком ключей, чем в QML.
    // Для списка порядок важен, у объекта сравниваются пары ключ и значение.
    function same(a, b) {
        if (a === b) {
            return true
        }
        if (!a || !b || typeof a !== "object" || typeof b !== "object"
                || Array.isArray(a) !== Array.isArray(b)) {
            return false
        }
        const keys = Object.keys(a)
        return keys.length === Object.keys(b).length && keys.every(key =>
            Object.prototype.hasOwnProperty.call(b, key) && same(a[key], b[key]))
    }

    // Делегат Qt может вернуть копию записи из QVariant. Пара ресурс и ключ
    // остаётся стабильной при любом пересоздании списка результатов.
    function matches(left, right) {
        return !!right && left.resource === right.resource && left.key === right.key
    }

    function edit(resource, key) {
        return edits.find(item => item.resource === resource && item.key === key)
    }

    // Сохраняем порядок включения досок. Новые доски Go добавляет
    // в конец списка в порядке каталога независимо от порядка нажатий.
    function enabledBoards() {
        const catalog = page("trackers")
        const saved = catalog.info?.enabledIds || []
        const order = id => saved.includes(id) ? saved.indexOf(id) : saved.length
        return (catalog.items || []).filter(row => value("trackers", "driver/" + row.id))
            .sort((a, b) => order(a.id) - order(b.id))
    }

    // Данные профиля видны в предпросмотре. Серверное поле использует
    // ввод человека, пока изменение не подтверждено и не отменено.
    function value(resource, key) {
        if (resource === "device") {
            return draft[key]
        }
        const change = edit(resource, key)
        const current = change ? change.value : page(resource).values?.[key]
        if (resource === "trackers" && key === "default" && current !== undefined) {
            const boards = enabledBoards()
            return boards.some(row => row.id === current) ? current : boards[0]?.id || ""
        }
        return current
    }

    // Ошибка может зависеть от другого поля или проекта на скрытой вкладке.
    // Сверяем пару с черновиком, чтобы исправление любого поля сразу снимало запрет.
    function storageProblem(resource, key) {
        if (resource !== "storage") {
            return ""
        }
        if (key === "highGiB" || key === "lowGiB") {
            const high = value(resource, "highGiB")
            const low = value(resource, "lowGiB")
            return (high ? low >= high : low !== 0) ? "prefStorageBand" : ""
        }
        if (key.startsWith("projectGiB/") || key.startsWith("runGiB/")) {
            const project = key.split("/")[1]
            const total = value(resource, "projectGiB/" + project)
            const limit = value(resource, "runGiB/" + project)
            return total && limit > total ? "prefStorageQuotaProblem" : ""
        }
        return ""
    }

    // При отмене включения или явном выключении доски убираем только
    // её ручное назначение. Автоматический выбор не создаёт вторую правку.
    function discardDisabledBoard(item) {
        if (item.resource !== "trackers" || !item.key.startsWith("driver/")) {
            return
        }
        const selected = edit("trackers", "default")
        if (selected && item.key === "driver/" + selected.value && !value("trackers", item.key)) {
            edits = edits.filter(other => !matches(other, selected))
        }
    }

    /**
     * Старое значение остаётся неизменным при повторном вводе. Число
     * с ошибкой тоже живёт в черновике, чтобы не потеряться при переходе.
     */
    function put(field, value, invalid = false) {
        if (!opened || saving) {
            return
        }
        const resource = field.resource
        const key = field.key
        const local = resource === "device"
        const old = local ? profile.prefs[key] : page(resource).values?.[key]
        if (old === undefined) {
            return
        }

        const previous = edit(resource, key)
        const remaining = edits.filter(item => !matches(item, previous))
        if (!same(old, value) || invalid) {
            remaining.push(Object.assign({}, field, {
                before: previous ? previous.before : old,
                related: previous?.related || modelContext(field),
                conflict: !!previous?.conflict,
                value,
                invalid
            }))
        }
        edits = remaining
        discardDisabledBoard(field)
        if (local) {
            draft = Object.assign({}, draft, {[key]: value})
        }
        error = ""
    }

    // Возвращаем последнее известное значение сервера. Параметры в черновике
    // относятся к выбранной модели и отменяются вместе с ней.
    function undo(item) {
        if (saving) {
            return
        }
        const dependent = modelParameters(item.key)
        edits = edits.filter(other => !matches(other, item)
            && !(other.resource === item.resource && dependent.includes(other.key)))
        discardDisabledBoard(item)
        if (item.resource === "device") {
            const restored = Object.assign({}, draft)
            for (const key of [item.key].concat(dependent)) {
                restored[key] = profile.prefs[key]
            }
            draft = restored
        }
        error = ""
    }

    // Зависимые поля сбрасываются одной группой при выборе другой модели.
    // Отмена модели возвращает вместе с ней прежние параметры.
    function modelParameters(key) {
        if (key === "preferred") {
            return ["preferredMode", "preferredEffort", "preferredSpeed"]
        }
        if (key === "chatTitleModel") {
            return ["chatTitleEffort", "chatTitleSpeed"]
        }
        return key === "arbiterModel" ? ["arbiterEffort", "arbiterSpeed"] : []
    }

    // Скорость и усилие зависят от пары, которую видел человек. При смене
    // самой пары проверяем также параметры, даже если они уже были пусты.
    function modelContext(field) {
        const result = {}
        if (field.resource !== "prefs") {
            return result
        }

        const values = page("prefs").values
        for (const model of ["arbiterModel", "chatTitleModel"]) {
            const parameters = modelParameters(model)
            const related = field.key === model ? parameters : parameters.includes(field.key) ? [model] : []
            for (const key of related) {
                if (values[key] !== undefined) {
                    result[key] = values[key]
                }
            }
        }
        return result
    }

    // После явного решения принимаем текущий снимок за исходную точку.
    // При исчезновении параметра в новой схеме запись недоступна.
    function keep(item) {
        const live = page(item.resource).values?.[item.key]
        if (live !== undefined && !saving) {
            const accepted = Object.assign({}, item, {
                before: live,
                related: modelContext(item),
                conflict: false
            })
            edits = edits.map(other => matches(other, item) ? accepted : other)
            error = ""
        }
    }

    /**
     * При перечитывании снимаем изменения, уже принятые сервером. Чужое
     * значение оставляет намерение видимым до отдельного решения пользователя.
     */
    function reconcile(resource, values) {
        edits = edits.filter(item => item.resource !== resource || item.invalid
            || !same(item.value, values[item.key])).map(item => {
            if (item.resource !== resource) {
                return item
            }
            const conflict = !same(item.before, values[item.key])
                || Object.keys(item.related).some(key => !same(item.related[key], values[key]))
            return item.conflict === conflict ? item : Object.assign({}, item, {conflict})
        })
    }

    // Даже при неудаче одного чтения очередь продолжается. Готовый снимок
    // сохраняется до успешного обновления, в том числе при потере связи.
    function received(reply) {
        if (!reading || !opened) {
            return
        }
        const job = reading
        reading = null

        if (job.obsolete) {
            providersPending = false
            load("providers", "", true, "sync")
            return
        }
        if (reply.error) {
            const failure = {
                error: reply.error,
                action: job.action
            }

            failures = Object.assign({}, failures, {[job.name]: failure})
        } else {
            pages = Object.assign({}, pages, {[job.name]: reply})
            const values = reply.values || {}
            reconcile(job.name, values)

            if (job.check) {
                verifyWrite(job, values)
            } else if (job.resource === "speechInstallation" && reply.info?.status
                       && reply.info.status !== "running") {
                // Установка меняет готовность без изменения черновика.
                // Получаем итог после завершения проверки модели на сервере.
                load("speech", "", true)
            } else if (job.resource === "providers" && job.action !== "sync") {
                // Обзор может первым узнать о восстановлении доступа. После его чтения
                // сверяем каталог окна. При событии SSE окно уже запросило этот снимок.
                updated(job.resource)
            }
        }
        if (job.resource === "providers" && providersPending) {
            providersPending = false
            if (!reply.error) {
                load("providers", "", true, "sync")
            }
        }
        readNext()
    }

    // Сверка после потери ответа может оказаться единственным подтверждением.
    // Обновляем рабочие панели и снимаем предупреждение лишь при полном совпадении.
    function verifyWrite(job, values) {
        const keys = Object.keys(job.check)
        const accepted = keys.filter(key => same(job.check[key], values[key]))
        if (accepted.length) {
            updated(job.name)
        }
        if (accepted.length === keys.length && error === "settingsUnknown") {
            error = ""
        }
    }

    // Сохраняем один ресурс за запрос. У исполнителей один POST на поле,
    // настройки плагина должны попасть на сервер раньше его включения.
    function group(item) {
        if (item.resource === "providers") {
            return "providers/" + item.key
        }
        if (item.resource === "plugins") {
            const parts = item.key.split("/")
            return "plugins/" + parts[0] + (parts[1] === "enabled" ? "/2" : "/1")
        }
        return item.resource
    }

    // Приостанавливаем чтение на время записи, сохраняя адреса запросов.
    // При отказе пользователь останется в окне и сможет продолжить работу.
    function apply() {
        if (!opened || saving || verifying || !valid) {
            return
        }
        saving = true
        error = ""
        if (reading) {
            waiting = [reading].concat(waiting)
            reading = null
            reader.reset()
        }
        writeNext()
    }

    /**
     * Запись локального профиля завершает серию. Подтверждённые серверные
     * изменения не попадают в QSettings или в повтор после частичного успеха.
     */
    function writeNext() {
        const remote = edits.filter(item => item.resource !== "device")
        if (!remote.length) {
            if (edits.length) {
                profile.apply(draft, true)
            }
            draft = profile.prefs
            edits = []
            saving = false
            saved()
            if (opened) {
                readNext()
            }
            return
        }

        const selected = remote.map(item => group(item)).sort()[0]
        const entries = remote.filter(item => group(item) === selected)
        const first = entries[0]
        // Go проверит и связанные поля. В HTTP попадут только изменения
        // после сверки со свежим снимком, без расширения черновика.
        const before = Object.assign({}, ...entries.map(item => item.related))
        const patch = Object.assign({}, before)
        for (const item of entries) {
            patch[item.key] = item.value
            before[item.key] = item.before
        }
        if (first.resource === "trackers") {
            const current = page("trackers").values.default
            const target = value("trackers", "default")
            if (current !== target && patch.default === undefined) {
                before.default = current
                patch.default = target
            }
        }
        sending = {
            module: "settings",
            kind: "write",
            resource: first.resource,
            id: first.entity || "",
            input: {confirm: first.confirm || ""},
            before,
            patch
        }
        if (first.resource === "storage") {
            sending.revision = page("storage").info.revision
        }
        writer.fetch(sending)
    }

    /**
     * Неподтверждённый ключ не считаем записанным. При обрыве ответ мог
     * потеряться уже после записи, поэтому сверяем состояние без повтора POST.
     */
    function written(reply) {
        if (!sending || !saving || !opened) {
            return
        }
        const sent = sending
        sending = null
        const name = sent.resource
        const previous = page(name)
        // Настройки диска передают полный каталог, из которого мог исчезнуть проект.
        const replace = name === "storage" && reply.items
        const values = Object.assign({}, replace ? {} : previous.values, reply.values || {})
        // Успех может содержать только принятые ключи. При конфликте сервер
        // возвращает актуальные значения всего изменяемого объекта.
        if (reply.error === "settingsConflict" && reply.values) {
            for (const key of Object.keys(sent.patch)) {
                if (reply.values[key] === undefined) {
                    delete values[key]
                }
            }
        }
        pages = Object.assign({}, pages, {
            [name]: Object.assign({}, previous, replace ? {items: reply.items} : {},
                reply.info ? {info: reply.info} : {}, {values})
        })
        reconcile(name, values)

        restart = restart || !!reply.info?.restart
        if (reply.values) {
            updated(name)
        }
        const missing = Object.keys(sent.patch).some(key => !same(sent.patch[key], reply.values?.[key]))
        if (reply.error || missing) {
            saving = false
            error = reply.unknown ? "settingsUnknown" : reply.error || "settingsNotSaved"
            if (reply.unknown || !reply.values) {
                waiting = waiting.filter(job => job.name !== name)
                failures = Object.assign({}, failures, {[name]: ""})
                const check = reply.unknown ? sent.patch : null
                waiting = [{name, resource: name, id: "", refresh: false, check}].concat(waiting)
            }
            readNext()
            return
        }
        writeNext()
    }

    property Connections reads: Connections {
        target: state.reader
        function onReceived(page) {
            state.received(page)
        }
    }

    property Connections writes: Connections {
        target: state.writer
        function onReceived(page) {
            state.written(page)
        }
    }
}
