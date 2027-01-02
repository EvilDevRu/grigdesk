import QtQuick
import "../../services"
import "../../theme"

QtObject {
    id: index

    required property var desk
    required property SettingsSession session
    readonly property var labels: desk.labels
    readonly property var draft: session.draft
    readonly property var speechInfo: session.page("speech").info || ({})
    readonly property var speechDrivers: speechInfo.drivers || []
    readonly property var speechComputeDrivers: speechDrivers.filter(driver =>
        driver.options?.includes("compute") && (driver.id === session.value("speech", "engine")
            || driver.id === session.value("speech", "videoEngine"))).map(driver => driver.label)
    readonly property SettingsDeclarations declarations: SettingsDeclarations {
        catalogs: index.desk.catalogs?.settings
        language: index.desk.language || "ru"
    }
    readonly property RunnerLabels words: RunnerLabels {
        labels: index.labels
    }

    // Каждое описание раздела задаёт постоянный адрес, подпись, значок
    // и порядок вкладок. Поиск и узкое меню используют те же адреса.
    readonly property var local: [
        ["appearance", "appearance", "theme", ["prefStyle", "prefType", "prefBehavior"]],
        ["sidebars", "sidebars", "panel", ["leftSide", "rightSide"]],
        ["messages", "chats", "chat", ["prefNew", "messages", "prefList"]],
        ["editor", "editor", "code", ["prefEdit", "prefFiles"]],
        ["alerts", "prefAlerts", "bell", ["prefEvents", "prefQuiet"]],
        ["shortcuts", "prefHotkeys", "keyboard", ["prefGeneral", "editor"]]
    ]
    readonly property var remote: [
        ["connection", "prefConnection", "rack", ["prefMachines", "prefDevices", "prefDirect"]],
        ["agents", "agents", "spark", ["prefOverview", "prefAccess", "prefModels",
            "prefLimits", "prefInstall", "prefOptions", "MCP"]],
        ["automation", "prefAuto", "pipeline", ["prefStart", "prefContext", "prefArbiter",
            "prefControl", "prefTasks", "prefChatTitles"]],
        ["integrations", "prefIntegrations", "integrate",
            ["prefTrackers", "github", "telegram", "ssh", "db"]],
        ["tools", "tools", "terminal", ["docker", "prefGit", "showcase"]],
        ["speech", "prefSpeech", "mic", ["prefVoice", "prefMeetings", "prefVoiceModels"]],
        ["plugins", "prefPlugins", "puzzle", ["prefInstalled", "prefCatalog"]],
        ["storage", "prefStorage", "db", ["prefOverview", "prefStorageAuto", "prefLimits"]],
        ["system", "system", "options", ["prefStart", "prefNetwork", "prefUpdates",
            "prefProcesses", "prefDiagnostic"]]
    ]
    readonly property var about: ["about", "about", "info", ["version", "prefDiagnostic", "uiKit"]]
    readonly property var all: local.concat(remote, [about])

    // Строки формы описаны отдельно от раскладки. Поля одной вкладки могут
    // относиться к разным API, например лимиты и каталог исполнителей.
    readonly property var rows: [
        group("appearance", 0, "device", [
            ["theme", "theme", "tiles"],
            ["tint", "prefColor", "tint"],
            ["customAccent", "customAccent", "accent"],
            ["density", "density", "density"],
            ["rounding", "rounding", "choice"]
        ]),
        group("appearance", 1, "device", [
            ["typeface", "typeface", "choice"],
            ["weight", "weight", "choice"],
            ["scale", "scale", "choice", "prefScaleHint"]
        ]),
        group("appearance", 2, "device", [
            ["language", "prefLanguage", "choice", desk.profile.overrideLanguage ? "prefLangOverride" : ""],
            ["motion", "motion", "choice"],
            ["restoreSection", "prefRestore", "toggle", "prefRestoreHint"]
        ].concat(Skin.desktopWindowChrome ? [["systemFrame", "systemFrame"]] : [])),
        group("sidebars", 0, "device", [
            ["rail", "projectRail"],
            ["leftOrder", "prefSideOrder", "order"],
            ["leftHidden", "prefSideHidden", "order"]
        ]),
        group("sidebars", 1, "device", [
            ["rightOrder", "prefToolOrder", "order"],
            ["rightHidden", "prefToolHidden", "order"]
        ]),
        group("messages", 0, "device", [
            ["preferred", "preferredModel", "modelKey", "prefModelHint"],
            ["preferredMode", "mode", "choice", "prefModeHint"],
            ["preferredEffort", "effort", "choice"],
            ["preferredSpeed", "speed", "modelSpeed", "prefTitleSpeedHint"]
        ]),
        group("messages", 1, "device", [
            ["measure", "readingWidth", "choice"],
            ["size", "fontSize", "choice"],
            ["ctrl", "sendKey", "choice", "prefSendHint"],
            ["time", "time"],
            ["markdown", "markdown"]
        ]),
        group("messages", 2, "device", [
            ["preview", "preview"],
            ["modelsInList", "modelInList"]
        ]),
        group("editor", 0, "device", [
            ["editorFont", "prefEditorFont", "choice"],
            ["editorSize", "prefEditorSize", "choice"],
            ["editorIndent", "prefEditorIndent", "choice"],
            ["editorWrap", "prefEditorWrap"],
            ["editorNumbers", "prefEditorNumbers"],
            ["editorHighlight", "prefEditorHighlight"]
        ]),
        group("editor", 1, "device", [
            ["editorBlur", "prefEditorBlur", "toggle", "prefEditorBlurHint"],
            ["editorTrim", "prefEditorTrim", "toggle", "prefEditorTrimHint"]
        ]),
        group("alerts", 0, "device", [
            ["notifications", "prefNotice", "toggle", "prefNoticeHint"],
            ["notifyAnswer", "prefNotifyAnswer"],
            ["notifyRequest", "prefNotifyRequest"],
            ["notifyDecision", "prefNotifyDecision"],
            ["notifySound", "prefNotifySound"]
        ]),
        group("alerts", 1, "device", [
            ["quiet", "prefQuiet", "toggle", "prefQuietHint"],
            ["quietFrom", "prefFrom", "choice"],
            ["quietTo", "prefTo", "choice"]
        ]),
        group("shortcuts", 0, "device", [
            ["keyNew", "newChat", "choice"],
            ["keySettings", "settings", "choice"],
            ["keyFocus", "focusMode", "choice"]
        ]),
        group("shortcuts", 1, "device", [
            ["keySave", "prefSaveFile", "choice"],
            ["keyFile", "prefOpenFile", "choice"],
            ["keyProject", "prefProjectSearch", "choice"]
        ]),
        group("connection", 2, "direct", [
            ["enabled", "prefDirect", "toggle", "prefDirectHint"],
            ["host", "prefInterface", "choice"],
            ["port", "prefPort", "number", "", 1, 65535]
        ]),
        group("agents", 2, "prefs", [["showAllModels", "prefAllModels", "toggle", "prefAllHint"]]),
        group("agents", 3, "prefs", [
            ["providerUsageAutoRefresh", "prefQuota", "toggle", "prefQuotaAutoHint"]
        ]),
        group("automation", 0, "prefs", [
            ["gitRefreshBeforeRun", "prefSync", "toggle", "prefSyncHint"],
            ["pipelineAutoStart", "prefAutoStart", "toggle", "prefStartHint"]
        ]),
        group("automation", 1, "prefs", [
            ["chatLiveSessions", "prefKeepAlive", "toggle", "prefKeepHint"],
            ["chatAutoContinue", "prefResume", "toggle", "prefResumeHint"],
            ["chatAutoCompactWindow", "prefCompactChat", "number", "prefCompactHint"],
            ["stageAutoCompactWindow", "prefCompactStage", "number", "prefCompactHint"]
        ]),
        group("automation", 2, "prefs", [
            ["arbiterModel", "prefArbiterModel", "modelKey"],
            ["arbiterEffort", "prefArbiterEffort", "choice"],
            ["arbiterSpeed", "prefArbiterSpeed", "modelSpeed", "prefTitleSpeedHint"],
            ["arbiterAuto", "prefAnalyze", "toggle", "prefAnalyzeHint"],
            ["arbiterAutoApply", "prefArbiterApply", "toggle", "prefArbiterApplyHint",
                null, null, "prefArbiterApplyConfirm"],
            ["arbiterAutoGates", "prefArbiterGates", "toggle", "prefArbiterGatesHint",
                null, null, "prefArbiterGatesConfirm"],
            ["arbiterAutoPublish", "prefArbiterPublish", "toggle", "prefArbiterPublishHint",
                null, null, "prefArbiterPublishConfirm"]
        ]),
        group("automation", 3, "prefs", [
            ["runSilenceWindow", "prefSilence", "number", "prefSilenceHint"]
        ]),
        group("automation", 5, "prefs", [
            ["chatTitleEnabled", "prefTitleEnabled", "toggle", "prefTitleHint"],
            ["chatTitleModel", "prefTitleModel", "modelKey", "prefTitleModelHint"],
            ["chatTitleEffort", "effort", "choice", "prefTitleEffortHint"],
            ["chatTitleSpeed", "speed", "modelSpeed", "prefTitleSpeedHint"]
        ]),
        group("integrations", 0, "trackers", [["default", "prefDefaultBoard", "choice"]]),
        group("speech", 0, "speech", [
            ["engine", "prefDictationEngine", "choice"],
            ["language", "prefDictationLang", "choice"],
            ["quality", "prefDictationQuality", "choice"],
            ["model", "prefSpeechModel", "choice"],
            ["conditionOnPreviousText", "prefPreviousText"],
            ["vadSilenceMs", "prefVad", "number", "", 100, 5000],
            ["dictionary", "prefDictionary", "text", "prefDictionaryHint"]
        ]),
        group("speech", 1, "speech", [
            ["videoEngine", "prefMeetingEngine", "choice"],
            ["videoLanguage", "prefMeetingLanguage", "choice"],
            ["videoQuality", "prefVideoQuality", "choice"],
            ["videoModel", "prefVideoModel", "choice"]
        ]),
        group("speech", 2, "speech", [
            ["device", "prefProcessor", "choice"],
            ["computeType", "prefCompute", "choice"],
            ["resident", "prefResident"],
            ["keepAliveMin", "prefKeepMinutes", "number", "", 0, 60]
        ]),
        group("storage", 1, "storage", [
            ["enabled", "prefStorageEnabled", "toggle", "prefStorageEnabledHint"],
            ["temporaryHours", "prefStorageHours", "number", "prefStorageHoursHint", 0, 87600],
            ["resultDays", "prefStorageDays", "number", "prefStorageDaysHint", 0, 3650],
            ["interruptedEnabled", "prefStorageInterrupted", "toggle", "prefStorageInterruptedHint",
                0, 1, "prefStorageInterruptedConfirm"],
            ["interruptedDays", "prefStorageInterruptedDays", "number", "prefStorageAgeHint", 1, 3650],
            ["highGiB", "prefStorageHigh", "number", "prefStorageHighHint", 0, 1000000],
            ["lowGiB", "prefStorageLow", "number", "prefStorageLowHint", 0, 1000000],
            ["freeGiB", "prefStorageFree", "number", "prefStorageFreeHint", 0, 1000000]
        ]),
        group("storage", 2, "storage", [
            ["warnGiB", "prefStorageWarn", "number", "prefStorageWarnHint", 0, 1000000],
            ["reserveGiB", "prefStorageReserve", "number", "prefStorageReserveHint", 0, 1000000],
            ["maxRunGiB", "prefStorageMax", "number", "prefStorageMaxHint", 0, 1000000]
        ]),
        group("system", 0, "autostart", [["enabled", "prefAutostart", "toggle", "prefAutostartHint"]]),
        group("system", 0, "vpn", [
            ["requireVpn", "prefVpn", "toggle", "prefVpnHint"],
            ["iface", "prefVpnInterface", "text"],
            ["probe", "prefProbe", "text"]
        ]),
        group("system", 1, "prefs", [["httpCompression", "prefCompress", "toggle", "prefCompressHint"]]),
        group("system", 4, "logging", [["level", "prefLogLevel", "choice"]])
    ].reduce((list, group) => list.concat(group), [])

    readonly property var dockerPermissions: [
        "docker/field/allowVolumeRemoval",
        "docker/field/allowImagePruneAll",
        "docker/field/allowExec"
    ]

    // Общая форма строит строки и поисковые результаты по одной схеме.
    // Подписи извлекаются только из объявленных ключей языка интерфейса.
    function group(section, tab, resource, entries) {
        return entries.map(row => ({
            section,
            tab,
            resource,
            key: row[0],
            title: labels[row[1]],
            type: row[2] || "toggle",
            hint: labels[row[3]] || "",
            min: row[4] ?? 0,
            max: row[5] ?? 2147483647,
            confirmOn: row[6] ? labels[row[6]] : ""
        }))
    }

    function section(key) {
        return all.find(row => row[0] === key) || local[0]
    }

    function title(key) {
        return labels[section(key)[1]]
    }

    function tabTitle(key, tab) {
        const name = section(key)[3][tab]
        return name === "MCP" ? name : labels[name] || ""
    }

    function field(key, resource = "device") {
        return rows.find(row => row.key === key && row.resource === resource)
    }

    function server(key) {
        return remote.some(row => row[0] === key)
    }

    function displayPath(item) {
        return [title(item.section), tabTitle(item.section, item.tab), item.owner]
            .filter(Boolean).join("  ›  ")
    }

    // Схема объявления полей общая для поиска, формы и строки изменений.
    // Ключ привязан к модулю и владельцу, совпадение подписей безопасно.
    function dynamic(card, item, resource) {
        const plugin = resource === "plugins"
        const field = declarations.field(card, item, plugin)
        return Object.assign({}, field, {
            title: field.label || field.key.split("/").pop(),
            section: plugin ? "plugins" : "agents",
            tab: plugin ? 0 : 5,
            resource,
            entity: card.id,
            owner: card.name,
            secret: field.type === "secret" || field.secret === true,
            confirmOn: permission(field) || field.confirmOn || ""
        })
    }

    // Чувствительные права действуют на весь сервер, включая другие клиенты.
    // Исключаем случайное включение одним нажатием на переключатель.
    function permission(field) {
        if (field.key === "db/field/allowDdlAdmin") {
            return labels.prefConfirmDdl
        }

        const privileged = dockerPermissions.includes(field.key)
            || ["db/field/autoRead", "db/field/autoReadProd"].includes(field.key)

        return privileged ? labels.prefConfirmAgent + "\n" + (field.hint || "") : ""
    }

    function confirmation(field, on) {
        return declarations.confirmation(field, on)
    }

    function namedPlugin(item) {
        const card = declarations.plugin(item)
        const name = card.system && card.name === card.id ? labels[card.id] : ""
        return name ? Object.assign({}, card, {name}) : card
    }

    // Включение плагина отображается и в поиске, и в форме.
    // Несовместимый плагин можно выключить, но нельзя включить обратно.
    function pluginToggle(card) {
        return dynamic(card, {
            key: card.id + "/enabled",
            label: card.system && card.id === "docker" ? labels.prefDockerPlugin : card.name,
            hint: card.description || "",
            type: "toggle",
            disabled: card.incompatible && !card.enabled
        }, "plugins")
    }

    // У Docker права и параметры наблюдения решают разные задачи.
    // Сохраняем поля новых версий сервера и порядок внутри каждой группы.
    function pluginGroups(card, rows) {
        if (!card?.system || card.id !== "docker") {
            return rows.length ? [{rows}] : []
        }

        const permissions = {
            title: labels.prefPermissions,
            rows: []
        }
        const monitoring = {
            title: labels.prefDockerMonitoring,
            rows: [],
            compact: true
        }
        const other = {
            title: labels.prefOptions,
            rows: []
        }

        for (const row of rows) {
            if (dockerPermissions.includes(row.key)) {
                permissions.rows.push(row)
            } else if (["docker/field/logTailLines", "docker/field/statsIntervalSeconds"].includes(row.key)) {
                monitoring.rows.push(row)
            } else {
                other.rows.push(row)
            }
        }

        return [permissions, monitoring, other].filter(group => group.rows.length)
    }

    /**
     * В результатах есть адрес каждой вкладки, даже если на ней только
     * операции. Имена профилей, устройства и значения полей не индексируются.
     */
    function results(text) {
        const terms = text.trim().toLowerCase().split(/\s+/)
        const extras = {
            "agents/1": labels.prefSearchAccess,
            "agents/2": labels.prefSearchModel,
            "agents/3": labels.prefSearchLimits,
            "agents/4": labels.prefSearchPackages,
            "agents/6": labels.prefSearchMcp,
            "connection/1": labels.prefSearchDevices,
            "plugins/0": labels.prefSearchPlugins,
            "storage/0": labels.prefSearchStorage,
            "storage/2": labels.prefSearchQuotas,
            "system/3": labels.prefSearchProcesses
        }
        const entries = []
        for (const [section, , , tabs] of all) {
            for (let tab = 0; tab < tabs.length; ++tab) {
                const name = extras[section + "/" + tab] || tabTitle(section, tab)
                entries.push({section, tab, title: name, key: ""})
            }
        }
        for (const resource of ["plugins", "providers"]) {
            for (const source of session.page(resource).items || []) {
                const card = resource === "plugins" ? namedPlugin(source) : source
                if (resource === "plugins") {
                    entries.push(pluginToggle(card))
                } else {
                    entries.push({section: "agents", tab: 0, title: card.name, key: "", entity: card.id})
                }
                for (const field of card.settings || []) {
                    entries.push(dynamic(card, field, resource))
                }
            }
        }
        return rows.concat(entries).filter(item => {
            const source = [item.title, displayPath(item), item.hint, item.entity].join(" ").toLowerCase()
            return terms.every(term => source.includes(term))
        })
    }

    // Элемент выбора сравнивает строковые идентификаторы. Исходный тип
    // параметра сохраняется в значении для последующего применения.
    function options(values, names = []) {
        return values.map((value, i) => ({
            id: String(value),
            label: names[i] || String(value),
            value
        }))
    }

    // У названий пустая пара оставляет выбор самому чату. У арбитра
    // нет запасной модели, поэтому его поле приглашает выбрать исполнителя.
    function modelEmpty(key) {
        if (key === "arbiterModel") {
            return labels.prefArbiterChoose
        }
        return key === "chatTitleModel" ? labels.prefTitleCurrent : labels.defaults
    }

    function levels(model, empty = labels.defaults) {
        const values = [""].concat(Array.from(model?.efforts || []))
        return options(values, values.map(v => v ? words.effort(v) : empty))
    }

    function speeds(model) {
        const modes = Array.from(model?.chatSpeedModes || [])
        return options([""].concat(modes), [labels.defaults].concat(modes.map(k => words.speed(k))))
    }

    // Устаревшую скорость можно вернуть к умолчанию. В остальных случаях
    // поле полезно только при наличии ускоренного режима у конкретной модели.
    function showSpeed(items, value) {
        return !!value || items.some(item => item.id === "fast" || item.id === "ultrafast")
    }

    function unavailableSpeed(items, value) {
        return !!value && value !== "standard" && !items.some(item => item.id === value)
    }

    function titleModel() {
        const model = desk.catalog.modelByKey(session.value("prefs", "chatTitleModel"))
        return model?.untrustedText ? model : null
    }

    /**
     * Значения формы сохраняют исходный тип после выбора. Модели и режимы
     * берём только из живого каталога, с проверкой возможностей конкретной модели.
     */
    function choices(item) {
        const key = item.key
        const l = labels
        const selected = desk.catalog.modelByKey(draft.preferred)
        if (item.type === "select") {
            return options(item.options || [])
        }
        if (item.resource === "speech") {
            return voiceItems(key)
        }
        if (Commands.alternatives[key]) {
            return options([0, 1], Commands.alternatives[key])
        }
        if (Skin.options.choices[key] || key === "typeface" || key === "scale" || key === "editorFont") {
            return Skin.options.items(key === "editorFont" ? "typeface" : key, l)
        }
        switch (key) {
        case "language":
            return options(["ru", "en"], ["Русский", "English"])
        case "preferredEffort":
            return levels(selected)
        case "preferredMode":
            return [{id: "", label: l.prefAsk}].concat(Array.from(selected?.modes || [])
                .filter(m => !m.requiresExplicitSelection).map(m => ({
                    id: m.id,
                    label: desk.localMode ? m.label : l[m.id] || m.id
                })))
        case "preferredSpeed":
            return speeds(selected)
        case "chatTitleEffort":
            return levels(titleModel(), l.auto)
        case "chatTitleSpeed":
            return speeds(titleModel())
        case "measure":
            return options([620, 780, 960, 0], ["620", "780", "960", l.fullWidth])
        case "size":
            return options([13, 14, 15, 16, 17, 18, 19, 20])
        case "ctrl":
            return options([false, true], [Commands.send(false), Commands.send(true)])
        case "editorSize":
            return options([0].concat(Array.from({length: 14}, (_, i) => i + 11)), [l.defaults])
        case "editorIndent":
            return options(["auto", "2", "4", "tab"], [
                l.prefEditorDetect, l.editorSpaces.replace("{count}", 2),
                l.editorSpaces.replace("{count}", 4), l.editorTabs
            ])
        case "quietFrom":
        case "quietTo":
            const hours = Array.from({length: 24}, (_, i) => i)
            return options(hours, hours.map(v => String(v).padStart(2, "0") + ":00"))
        case "arbiterEffort":
            return levels(desk.catalog.modelByKey(session.value("prefs", "arbiterModel")))
        case "arbiterSpeed":
            return speeds(desk.catalog.modelByKey(session.value("prefs", "arbiterModel")))
        case "host":
            return [{id: "", label: l.prefChooseNetwork}].concat((session.page("direct").items || [])
                .map(row => ({id: row.host, label: row.name + " · " + row.host})))
        case "default": {
            const boards = session.enabledBoards()
            return boards.length ? boards.map(row => ({id: row.id, label: row.name || row.id}))
                : [{id: "", label: l.boardNone}]
        }
        case "level":
            return options(["inherit", "off", "errors", "decisions", "verbose"],
                [l.defaults, l.prefOff, l.prefErrors, l.prefDecisions, l.prefVerbose])
        }
        return []
    }

    // Модель для диктовки и видео использует один перечень вариантов.
    // Состояние двух вкладок зависит от черновика. Отмена смены движка
    // сразу возвращает прежние параметры и переопределение модели.
    function speechDriver(video) {
        const id = session.value("speech", video ? "videoEngine" : "engine")
        return speechDrivers.find(driver => driver.id === id)
    }

    /**
     * Для сервера без каталога сохраняем прежний набор настроек. С каталогом
     * каждая вкладка показывает только применимые к её движку параметры.
     */
    function speechField(key) {
        if (!speechDrivers.length) {
            return !["engine", "videoEngine", "videoLanguage"].includes(key)
                && (!speechInfo.windows || ["model", "quality", "language", "dictionary"].includes(key))
        }

        const dictation = speechDriver(false)
        const meeting = speechDriver(true)
        const video = key.startsWith("video")
        const driver = video ? meeting : dictation
        if (key === "engine" || key === "videoEngine") {
            return true
        }
        if (["device", "computeType", "resident", "keepAliveMin"].includes(key)) {
            return speechComputeDrivers.length > 0
        }
        if (key === "dictionary") {
            return [dictation, meeting].some(item => item?.options.includes("dictionary"))
        }
        if (!driver?.scenarios.includes(video ? "video" : "dictation")) {
            return false
        }

        const option = ({
            model: "model",
            videoModel: "model",
            quality: "quality",
            videoQuality: "quality",
            conditionOnPreviousText: "context",
            vadSilenceMs: "vad"
        })[key]
        return !option || driver.options.includes(option)
    }

    /**
     * Языки и модели приходят из проверенного каталога. Пустая модель
     * возвращает пресет качества, пустой язык встречи наследует язык диктовки.
     */
    function voiceItems(key) {
        const l = labels
        const video = key.startsWith("video")
        const driver = speechDriver(video)

        if (key === "engine" || key === "videoEngine") {
            const scenario = video ? "video" : "dictation"
            const choices = speechDrivers.filter(item => item.scenarios.includes(scenario))
            return options(choices.map(item => item.id), choices.map(item => item.label))
        }
        if (key === "language" || key === "videoLanguage") {
            const names = {"": l.prefLikeDictation, auto: l.prefDetect, ru: "Русский", en: "English",
                uk: "Українська"}
            const languages = driver?.languages || ["auto", "ru", "en"]
            const values = video ? [""].concat(languages) : languages
            return options(values, values.map(language => names[language]))
        }
        switch (key) {
        case "quality":
        case "videoQuality":
            return options(["fast", "balanced", "accurate"], [l.prefFast, l.prefBalanced, l.prefAccurate])
        case "device":
            return options(["auto", "cpu", "cuda"], [l.auto, "CPU", "CUDA"])
        case "computeType":
            return options(["", "int8", "int8_float16", "float16", "float32"], [l.defaults])
        }
        const models = driver?.models || ["small", "medium", "large-v3", "large-v3-turbo"]
        return options([""].concat(models), [l.defaults])
    }

    /**
     * Сверка отображает значения обычных полей. Тип secret сейчас не
     * поддерживается Go, поэтому здесь маскируются и тип, и явный признак.
     */
    function display(item, value) {
        if (item.secret || item.type === "secret") {
            return "••••"
        }
        if (item.type === "model" || item.type === "modelKey") {
            const key = item.type === "model" ? desk.catalog.key(value) : value
            const entry = desk.catalog.modelByKey(key)
            const name = entry ? [entry.providerName || entry.provider, entry.name || entry.id]
                : [key || modelEmpty(item.key)]
            return name.concat(value?.effort && words.effort(value.effort),
                value?.speed && words.speed(value.speed)).filter(Boolean).join(" · ")
        }
        if (item.type === "modelSpeed") {
            return words.speed(value)
        }
        if (value && ["arbiterEffort", "chatTitleEffort", "preferredEffort"].includes(item.key)) {
            return words.effort(value)
        }
        if (Array.isArray(value)) {
            const entries = desk.sections
            return value.map(id => entries.some(row => row.id === id) ? labels[id] || id : id)
                .join(", ") || labels.defaults
        }
        if (item.type === "toggle" || item.type === "checkbox") {
            return value ? labels.prefEnabled : labels.prefDisabled
        }
        if (["number", "text", "string", "accent"].includes(item.type)) {
            return String(value ?? "") || labels.prefNone
        }
        return choices(item).find(row => row.id === String(value))?.label || String(value || labels.prefNone)
    }
}
