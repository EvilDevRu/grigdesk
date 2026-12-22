import QtQuick

QtObject {
    id: catalog
    required property var reader
    property var models: []
    property bool showAllModels: false
    property var projects: []
    property var tasks: []
    property string error: ""
    property bool fetching: false

    // Собираем по одной иконке из уже отобранных для чата моделей.
    // Порядок задаёт каталог, появление или пропажа замеров его не меняет.
    readonly property var providers: {
        const result = new Map()
        for (const model of models) {
            if (model.provider && !result.has(model.provider)) {
                result.set(model.provider, {
                    id: model.provider,
                    name: model.providerName || model.provider,
                    color: model.providerColor || ""
                })
            }
        }
        return Array.from(result.values())
    }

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
            showAllModels = false
            models = []
            projects = []
            tasks = []
            error = ""
        }
        fetching = true
        reader.fetch({module: "catalog", kind: "list"})
    }

    property Connections result: Connections {
        target: catalog.reader
        function onReceived(page) {
            catalog.fetching = false
            catalog.error = page.error || ""
            if (!page.error) {
                catalog.projects = Array.from(page.rows.projects || [])
                catalog.showAllModels = !!page.rows.showAllModels
                catalog.models = Array.from(page.rows.models || [])
                catalog.tasks = Array.from(page.rows.tasks || [])
            }
        }
    }
}
