import QtQuick

QtObject {
    id: catalog
    required property var reader
    required property var workspaceReader
    property var watcher: null
    property var models: []
    property var commands: ({})
    property var topbar: null
    property var upgradeTargets: new Map()
    property bool showAllModels: false
    property string error: ""
    property bool fetching: false
    property bool partial: false

    // Пустой каталог требует проверки установки и доступа. Ограничения
    // конкретного выбора объясняем только при наличии моделей на сервере.
    readonly property string modelProblem: fetching ? "loading"
        : error || (models.length ? "noModel" : "noChatModels")

    property var projects: []
    property var tasks: []
    property string workspaceError: ""
    property bool workspaceFetching: false

    signal providersInvalidated(string accessChanged, string installation)

    // В настройках плагинов выбор по-прежнему ограничен моделями чата.
    // Этот же список используется в деморежиме, где нет серверных карточек.
    readonly property var chatProviders: {
        const result = new Map()
        for (const model of models) {
            if (model.provider && !result.has(model.provider)) {
                result.set(model.provider, {
                    id: model.provider,
                    name: model.providerName || model.provider,
                    color: model.providerColor || "",
                    updateAvailable: !!model.providerUpdate
                })
            }
        }
        return Array.from(result.values())
    }

    // Панель и обе таблицы лимитов берут один список. Пустой ответ сервера
    // очищает панель даже при наличии моделей в предыдущем снимке.
    readonly property var providers: (topbar ?? chatProviders).map(provider => {
        const update = upgradeTargets.get(provider.id)
        return update ? Object.assign({}, update, provider) : provider
    })

    /**
     * В выбранном чате и в каталоге имя модели хранится под разными ключами.
     * Для выбора и настроек используем общую пару исполнителя и модели.
     */
    function key(model) {
        return model ? model.provider + "/" + (model.id || model.model) : ""
    }

    function modelByKey(id) {
        return models.find(m => key(m) === id)
    }

    /**
     * У старых чатов может быть только идентификатор модели. При совпадении
     * у нескольких исполнителей нельзя приписывать разговор первому из них.
     */
    function chatModel(provider, model) {
        if (provider) {
            return modelByKey(key({provider, model}))
        }

        const matches = models.filter(entry => entry.id === model)
        return matches.length === 1 ? matches[0] : null
    }

    // Первое совпадение соответствует порядку задач в списке выбора.
    // При обновлении каталога все видимые подписи пересчитываются вместе.
    readonly property var taskTitles: {
        const titles = new Map()
        for (const task of tasks) {
            const id = String(task.id ?? "")
            if (id && !titles.has(id)) {
                titles.set(id, String(task.title || "").trim())
            }
        }
        return titles
    }

    /**
     * Заголовок задачи не копируется в поле переименования разговора.
     * Пока каталог загружается, используем номер из самой карточки.
     */
    function chatLabel(chat, fallback) {
        const id = String(chat?.taskId ?? "")
        const title = String(chat?.title || "").trim()
        if (!id || (title && title !== "#" + id)) {
            return title || fallback
        }
        const task = taskTitles.get(id)
        return "#" + id + (task ? " " + task : "")
    }

    function project(id) {
        return projects.find(p => p.id === id)
    }

    function primaryRepo(id) {
        const entry = project(id)
        return entry?.defaultRepoKey || entry?.repos?.[0]?.key || ""
    }

    // Скрытая старая версия остаётся в каталоге для открытых чатов.
    // В новый выбор она попадает только с разрешения сервера.
    readonly property var selectable: models.filter(m => showAllModels || !m.extra)
    readonly property var choices: selectable.map(m => ({
        id: key(m),
        label: m.provider + "  ·  " + (m.name || m.id)
    }))

    /**
     * Смена подключения сбрасывает предыдущий каталог сразу.
     * При обновлении на том же сервере продолжаем показывать доступные данные.
     */
    function refresh(reset = false) {
        if (reset) {
            partial = false
            showAllModels = false
            upgradeTargets = new Map()
            models = []
            topbar = null
            commands = ({})
            projects = []
            tasks = []
            error = ""
            workspaceError = ""
        }

        retry.stop()

        if (watcher) {
            fetching = true
            fallback.restart()
            subscribe()
        } else {
            refreshModels()
        }

        refreshWorkspace()
    }

    function subscribe() {
        watcher?.fetch({module: "catalog", kind: "watch"})
    }

    /**
     * На первом входе даём настроить уже проверенную модель нового чата.
     * Ранний ответ заполняет только пустое меню и не завершает общий сбор.
     */
    function showChatModels(rows) {
        if (!fetching || models.length || !rows.models?.length) {
            return
        }

        partial = true
        showAllModels = !!rows.showAllModels
        models = Array.from(rows.models)
    }

    /**
     * Доступ и установка могут поменяться в другом окне. Отзываем только его
     * исполнителя, остальные группы и команды доступны до конца новой проверки.
     */
    function revoke(provider) {
        partial = true
        models = models.filter(model => model.provider !== provider)
        if (topbar) {
            topbar = topbar.filter(item => item.id !== provider)
        }

        const remaining = Object.assign({}, commands)
        delete remaining[provider]
        commands = remaining

        const targets = new Map(upgradeTargets)
        targets.delete(provider)
        upgradeTargets = targets
    }

    // Первый снимок читаем сразу после входа в поток. Медленное подключение
    // к SSE не должно задерживать выбор модели больше секунды.
    property Timer fallback: Timer {
        interval: 1000
        onTriggered: catalog.refreshModels()
    }

    property Timer retry: Timer {
        interval: 5000
        onTriggered: catalog.subscribe()
    }

    property Connections updates: Connections {
        target: catalog.watcher

        // Повторный вход в поток не очищает уже загруженный каталог.
        // Данные прежней учётной записи снимаем до фоновой сверки.
        function onReceived(page) {
            if (page.error || page.end) {
                if (catalog.fallback.running) {
                    catalog.refreshModels()
                }

                catalog.retry.restart()
            } else if (page.sync) {
                if (page.accessChanged) {
                    catalog.revoke(page.accessChanged)
                }
                if (page.installation && page.installation !== page.accessChanged) {
                    catalog.revoke(page.installation)
                }
                catalog.refreshModels()
                catalog.providersInvalidated(page.accessChanged || "", page.installation || "")
            }
        }
    }

    function refreshModels() {
        fallback.stop()
        fetching = true
        reader.fetch({module: "catalog", kind: "list"})
    }

    function refreshWorkspace() {
        workspaceFetching = true
        workspaceReader.fetch({module: "catalog", kind: "workspace"})
    }

    property Connections result: Connections {
        target: catalog.reader
        function onReceived(page) {
            catalog.error = page.error || ""

            if (!page.error) {
                catalog.partial = false
                catalog.showAllModels = !!page.rows.showAllModels

                const changes = page.rows.updates || []

                catalog.upgradeTargets = new Map(changes.map(item => [item.id, item]))
                catalog.models = Array.from(page.rows.models || [])
                catalog.topbar = page.rows.topbar ?? null
                catalog.commands = page.rows.commands || ({})
            }
            catalog.fetching = false
        }
    }

    property Connections workspaceResult: Connections {
        target: catalog.workspaceReader
        function onReceived(page) {
            catalog.workspaceError = page.error || ""
            if (!page.error) {
                catalog.projects = Array.from(page.rows.projects || [])
                catalog.tasks = Array.from(page.rows.tasks || [])
            }
            catalog.workspaceFetching = false
        }
    }
}
