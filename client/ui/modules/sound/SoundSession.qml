pragma ComponentBehavior: Bound
import QtQuick
import "../../state"

Operation {
    id: studio
    required property var nav
    required property AppEvents events
    required property bool canDraft
    required property bool canInsert
    readonly property var labels: nav.labels
    readonly property var readers: nav.desk.readers
    readonly property var entry: nav.tools.find(item => item.id === "sound")
    readonly property bool available: !!entry && nav.desk.connected && !!nav.desk.port
        && nav.plugins.some(item => item.system && item.group === "tools" && item.id === "sound")
    readonly property bool busy: !!pending
    readonly property string section: library ? "library" : tab
    readonly property bool speech: tab === "speech"
    readonly property bool viaChat: !speech || engine === "chat"
    readonly property SoundDraft draft: tab === "effect" ? effects : tab === "music" ? music
        : sceneTarget ? narration : line
    readonly property SoundDraft line: SoundDraft {}
    readonly property SoundDraft narration: SoundDraft {}
    readonly property SoundDraft effects: SoundDraft { length: "2" }
    readonly property SoundDraft music: SoundDraft { length: "20" }

    property string tab: "speech"
    property bool library: false
    property string libraryKind: ""
    property string engine: ""
    property string language: ""
    property string voice: ""
    property string model: ""
    property string filter: ""
    property string selected: ""
    property var takes: []
    property var profiles: []
    property var pending: null
    property var incoming: null
    property var sceneTarget: null
    property bool reading: false
    property bool loadingVoices: false
    property string problem: ""
    property string catalogError: ""
    property string notice: ""

    readonly property var categories: [
        {id: "speech", label: labels.soundSpeech, icon: "mic"},
        {id: "effect", label: labels.soundEffects, icon: "sound"},
        {id: "music", label: labels.soundMusic, icon: "music"}
    ]
    readonly property var tabs: categories.concat({
        id: "library",
        label: labels.soundLibrary,
        icon: "library"
    })
    readonly property var services: [
        {id: "qwen-token", label: labels.soundToken},
        {id: "qwen-studio", label: labels.soundStudio},
        {id: "piper", label: labels.soundPiper},
        {id: "silero", label: labels.soundSilero},
        {id: "chat", label: labels.soundChatService}
    ]
    readonly property var paces: [
        {id: "slowest", label: labels.filmSlowest},
        {id: "slow", label: labels.filmSlow},
        {id: "normal", label: labels.filmNormal},
        {id: "fast", label: labels.filmFast},
        {id: "fastest", label: labels.filmFastest}
    ]
    readonly property var models: nav.desk.catalog.choices
        .filter(item => nav.desk.catalog.modelByKey(item.id)?.soundDraft)
    readonly property string draftModel: models.some(item => item.id === model) ? model
        : models.find(item => item.id === nav.desk.prefs.preferred)?.id || models[0]?.id || ""
    readonly property var profile: profiles.find(item => item.id === engine)
    readonly property var languages: (engine === "chat"
        ? ["ru", "en", "zh", "fr", "de", "es", "it", "pt", "ja", "ko"]
        : profile?.languages || []).map(id => ({
            id, label: Qt.locale(id).nativeLanguageName || id.toUpperCase()
        }))
    readonly property string trialMark: language.toUpperCase() + "*"
    readonly property var voices: (profile?.voices || [])
        .filter(item => item.languages.includes(language) || item.trialLanguages?.includes(language))
        .map(item => voiceChoice(item))
    readonly property bool instructions: viaChat || !!profile?.instruction
    readonly property int limit: viaChat ? 2000 : profile?.maxChars || 2000
    readonly property bool valid: !!draft.text.trim() && draft.text.length <= limit
        && (!instructions || draft.instruction.length <= 1200)
    readonly property bool ready: available && valid && !busy && (viaChat ? canDraft && !!draftModel
        : !loadingVoices && !!profile?.ready && voices.some(item => item.id === voice))
    readonly property var currentTakes: takes.filter(item => item.kind === tab)
    readonly property var matches: library ? takes.filter(item => item.saved
        && (!libraryKind || item.kind === libraryKind)
        && (!filter.trim() || searchText(item).includes(filter.trim().toLowerCase()))) : currentTakes
    readonly property var chosen: matches.find(item => item.id === selected) || matches[0] || null
    readonly property int savedCount: takes.filter(item => item.saved).length

    signal insert(var take, var context)
    signal returnToScene()
    signal showChats()
    signal takeReady()

    onSectionChanged: {
        notice = ""
        problem = ""
    }

    running: busy
    label: labels.sound
    description: pending?.kind === "speak" ? labels.soundSpeaking
        : pending?.kind === "import" ? labels.soundImporting
        : pending?.kind === "download" ? labels.filmDownloading : labels.filmSaving
    symbol: "sound"
    onActivate: reveal()

    function reveal() {
        if (available) {
            nav.choose(entry)
        }
    }

    // Библиотека меняет только список записей. Редактор на широком экране
    // продолжает работать с той же репликой, эффектом или музыкой.
    function chooseSection(id) {
        if (id !== "library") {
            tab = id
        }
        library = id === "library"
    }

    function serviceName(id) {
        return id === "chat" ? labels.soundFromChat : services.find(item => item.id === id)?.label || ""
    }

    // У китайских образцов показываем и латинскую часть ID, чтобы найденные
    // по ней голоса можно было различить даже без шрифта с иероглифами.
    function voiceChoice(item) {
        const trial = !!item.trialLanguages?.includes(language)
        const parts = [item.name]
        if (trial) {
            parts.push(trialMark)
            if (item.languages.includes("zh")) {
                parts.push(item.id.slice(item.id.lastIndexOf("-") + 1))
            }
        }
        return {
            id: item.id,
            trial,
            label: parts.join(" · ")
        }
    }

    function searchText(item) {
        return [item.title, item.voice, serviceName(item.engine),
            categories.find(t => t.id === item.kind)?.label].join(" ").toLowerCase()
    }

    // Переключение языка сбрасывает диктора только при явном выборе. Исчезнувший
    // при обновлении голос нельзя подменять первым доступным при следующем запуске.
    function chooseLanguage(id) {
        language = id
        voice = voices[0]?.id || ""
    }

    // Смена сервиса сохраняет подходящий язык. В том числе при медленном
    // чтении каталога выбор не зависит от того, какая вкладка сейчас открыта.
    function chooseEngine(id) {
        engine = id
        const preferred = language || nav.desk.language
        const supported = languages.find(item => item.id === preferred)
        chooseLanguage(supported?.id || languages[0]?.id || "")
        notice = ""
    }

    // Загружаем записи независимо от каталога. Отсутствие voice или долгий
    // запуск локального Python не мешает прослушать уже сохранённые дубли.
    function refresh() {
        if (!available || busy) {
            return
        }
        problem = ""
        if (!reading) {
            reading = true
            readers.soundList.fetch({module: "sound", kind: "list"})
        }
        if (!loadingVoices) {
            loadingVoices = true
            readers.soundVoices.fetch({module: "sound", kind: "voices"})
        }
    }

    // Независимая вкладка озвучки сохраняет свой текст. Правка сцены не заменяет
    // текущий черновик при проходе в чат и обратно, пока редакция та же.
    function openScene(project, scene) {
        if (!available || busy || !scene) {
            return
        }
        if (sceneTarget?.id !== project.id || sceneTarget?.scene !== scene.id
                || sceneTarget?.revision !== project.revision) {
            narration.clear()
            narration.text = scene.narration
            narration.pace = project.pace || "normal"
        }
        notice = ""
        problem = ""
        sceneTarget = {
            id: project.id,
            title: project.title,
            revision: project.revision,
            scene: scene.id,
            name: scene.title
        }
        chooseSection("speech")
        reveal()
    }

    // Выбор в плеере открывает подтверждение. До него ни исходное имя, ни
    // содержимое файла не отправляются в API студии, дубль не создаётся.
    function fromChat(chatId, file, title) {
        if (!available || busy) {
            return
        }
        incoming = {chatId, file, title}
        reveal()
    }

    /**
     * Текст роли отделён от задания и не трактуется как команда студии.
     * Результат отправится только после ручной проверки черновика в чате.
     */
    function prompt() {
        const what = speech ? labels.soundAskVoice : tab === "effect"
            ? labels.soundAskEffect : labels.soundAskMusic
        const params = speech ? labels.language + " — " + language
            : labels.filmDuration + " — " + labels.filmSeconds.replace("{seconds}", draft.length)
        const extra = draft.instruction.trim()
        return [
            what,
            params,
            extra ? labels.soundDirection + " — " + JSON.stringify(extra) : "",
            labels.soundAskResult,
            JSON.stringify(draft.text.trim())
        ].filter(Boolean).join("\n\n")
    }

    // Переход в чат не запускает модель и не требует API стороннего провайдера.
    // Для прямого вызова берём только поддержанные текущим профилем параметры.
    function create() {
        if (!ready) {
            return
        }
        if (viaChat) {
            events.compose({draftModel, draft: prompt()})
            return
        }
        library = false
        send({
            kind: "speak",
            speech: {
                engine,
                voice,
                language,
                pace: profile.pace ? draft.pace : "normal",
                text: draft.text,
                instruction: profile.instruction ? draft.instruction : ""
            }
        })
    }

    // Команда записи вытесняет старое чтение списка. Запоздалый ответ не должен
    // вернуть удалённый дубль или стереть результат новой платной операции.
    function send(query) {
        if (!available || busy) {
            return
        }
        if (reading) {
            reading = false
            readers.soundList.reset()
        }
        notice = ""
        problem = ""
        pending = query
        readers.soundWrite.fetch(Object.assign({module: "sound"}, query))
    }

    // Сохранение идёт вне страницы. Файловый диалог выдаёт место назначения,
    // через мост передаются только идентификатор и выбранный локальный URL.
    function download(id, destination) {
        if (!available || busy || !destination.toString()) {
            return
        }
        notice = ""
        problem = ""
        if (readers.soundDownload.fetchFilm("", id, "wav", destination)) {
            pending = {kind: "download"}
        } else {
            problem = labels.incompleteDownload
        }
    }

    // При сетевом отказе запрос синтеза не повторяется. Получить сохранённый
    // результат после разрыва связи можно обычным обновлением списка.
    function accept(page) {
        const job = pending
        pending = null
        if (!job) {
            return
        }
        if (page.error) {
            problem = labels[page.error] || labels.invalid
            return
        }
        if (job.kind === "download") {
            notice = labels.filmDownloaded
            return
        }
        takes = page.takes
        if (page.selected) {
            const result = takes.find(item => item.id === page.selected)
            if (job.kind === "import") {
                chooseSection(result.kind)
            }
            if (section === result.kind) {
                selected = result.id
                notice = result.warning ? labels.soundWarning : ""
                takeReady()
            }
        } else if (job.kind === "delete") {
            notice = labels.soundDeleted
        } else {
            notice = job.saved ? labels.soundSaved : labels.soundUnpinned
        }
    }

    // Окно живёт дольше выбранной машины. Убираем в том числе черновики сцен,
    // адрес импортируемой записи и ещё не завершённые чтения старого каталога.
    function clear() {
        incoming = null
        pending = null
        sceneTarget = null
        profiles = []
        takes = []
        selected = ""
        chooseSection("speech")
        libraryKind = ""
        model = ""
        filter = ""
        engine = ""
        language = ""
        voice = ""
        line.clear()
        narration.clear()
        effects.clear("2")
        music.clear("20")
        reading = false
        loadingVoices = false
        notice = ""
        problem = ""
        catalogError = ""
    }

    property Connections listResults: Connections {
        target: studio.readers.soundList
        function onReceived(page) {
            if (studio.reading) {
                studio.reading = false
                if (page.error) {
                    studio.problem = studio.labels[page.error] || studio.labels.invalid
                } else {
                    studio.takes = page.takes
                }
            }
        }
    }

    property Connections catalogResults: Connections {
        target: studio.readers.soundVoices
        function onReceived(page) {
            if (!studio.loadingVoices) {
                return
            }
            studio.loadingVoices = false
            studio.profiles = page.profiles || []
            studio.catalogError = page.error ? studio.labels[page.error] || studio.labels.invalid : ""
            if (!studio.engine) {
                studio.chooseEngine(page.preferred || "qwen-token")
            } else if (!studio.voice && studio.engine !== "chat") {
                studio.chooseEngine(studio.engine)
            }
        }
    }

    property Connections updates: Connections {
        target: studio.readers.soundWrite
        function onReceived(page) {
            studio.accept(page)
        }
    }

    property Connections downloads: Connections {
        target: studio.readers.soundDownload
        function onReceived(page) {
            studio.accept(page)
        }
    }
}
