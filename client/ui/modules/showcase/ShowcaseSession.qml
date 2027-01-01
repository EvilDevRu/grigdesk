pragma ComponentBehavior: Bound
import QtQuick
import "../../state"

// Редактор выгружается при переходе между разделами. Серверный запуск,
// форма незавершённой записи и состояние опроса принадлежат окну.
Operation {
    id: studio
    required property var nav
    readonly property var labels: nav.labels
    readonly property var readers: nav.desk.readers
    readonly property bool demo: nav.desk.port === 0
    readonly property var entry: nav.tools.find(item => item.id === "showcase")
    readonly property bool available: !!entry && nav.desk.connected
        && nav.plugins.some(item => item.system && item.group === "tools" && item.id === "showcase")
    readonly property bool watching: !!watchId
    readonly property bool busy: !!pending || watching || !!file
    readonly property bool writable: available && !busy && !resume
    readonly property bool canCancel: available && watching && !watcher.waiting && run?.state !== "cancelling"
    readonly property var movies: overview?.projects || []
    readonly property var targets: overview?.targets || []
    readonly property var scenes: project?.scenes || []
    readonly property var scene: scenes.find(item => item.id === selected) || scenes[0] || null
    readonly property int index: scene ? scenes.findIndex(item => item.id === scene.id) : -1
    readonly property bool sourceChanged: scenes.length > 0
        && (project.source?.taskId !== project.scriptSource?.taskId
            || project.source?.note !== project.scriptSource?.note)
    readonly property var finalFile: project?.latestFinal || null
    readonly property var target: project?.target || null
    readonly property bool recordable: target?.status === "ready"
        && !!target.scope?.capabilities?.includes("record")
    readonly property bool canBuild: writable && !failed && scenes.length > 0 && !sourceChanged
        && (recordable || !!project?.recordingReady)
    readonly property string targetName: target?.scope?.targetLabel
        || targets.find(item => item.ref.id === project?.ref?.id
            && item.ref.kind === project?.ref?.kind)?.label || project?.ref?.id || labels.filmNoTarget
    readonly property string voiceName: voices.find(item => item.id === project?.voiceRef)?.name
        || project?.voiceRef || labels.filmServerVoice
    readonly property var take: scene?.audioSource?.take
    readonly property string sceneVoice: scene?.audioSource?.kind !== "recorded" ? voiceName
        : take?.engine === "chat" ? labels.soundFromChat : take?.voice || labels.filmRecordedVoice
    readonly property bool previous: !!finalFile && (!finalFile.current || watching || resume
        || ["build", "result"].includes(pending?.kind))
    readonly property var activeStates: ["queued", "running", "cancelling"]
    readonly property var stages: [
        "preflight", "script-if-empty", "bindings", "voice-and-alignment",
        "record-if-needed", "timeline-and-assemble", "validate", "done"
    ]
    readonly property int step: Math.max(0, stages.indexOf(run?.stage))
    readonly property string progress: watching ? stageText() : file ? labels.filmDownloading
        : pending?.kind === "prepare" ? labels.filmPreparing
        : ["open", "result"].includes(pending?.kind) ? labels.loading
        : pending?.kind === "build" ? labels.filmStarting : labels.filmSaving

    property var overview: null
    property var voices: []
    property var project: null
    property var run: null
    property var pending: null
    property var failed: null
    property var file: null
    property string watchId: ""
    property string selected: ""
    property string problem: ""
    property string notice: ""
    property string listFailure: ""
    property string voiceFailure: ""
    property bool reading: false
    property bool readingVoices: false
    property bool resume: false
    property bool soundAvailable: false
    signal narrate(var movie, var scene)
    signal configure(var task, var existing, var draft)

    running: busy
    label: busy && available ? labels.showcase : ""
    description: progress
    symbol: "showcase"
    onActivate: reveal()

    function reveal() {
        if (entry) {
            nav.choose(entry)
        }
    }

    function clock(ms) {
        const time = Math.round(ms / 1000)
        const part = n => String(n).padStart(2, "0")
        return part(Math.floor(time / 60)) + ":" + part(time % 60)
    }

    // В подсказку попадает только текст объявленного отказа. Имена ошибок
    // известны клиенту и не используются как форматированный текст.
    function reason(page) {
        return page.message || labels[page.error] || labels.invalid
    }

    function stageText() {
        if (run?.state === "cancelling") {
            return labels.filmCancelling
        }
        return [labels.filmChecking, labels.filmPreparing, labels.filmBindings, labels.filmVoicing,
            labels.filmRecording, labels.filmAssembly, labels.filmValidating, labels.filmDone][step]
    }

    // Номер карточки не даёт разрешения на запись. Передаём данные формы
    // только после действия человека и при наличии включённого раздела.
    function start(task = null) {
        if (!writable || failed) {
            return
        }
        refresh()
        loadVoices()
        configure(task, null, null)
    }

    // После ошибки передаём начатую форму вместе с последней версией карточки.
    // При конфликте текста сцены решение принимает её собственный редактор.
    function settings() {
        if (writable && (project || failed?.form) && !failed?.edit) {
            refresh()
            loadVoices()
            configure(null, project, failed?.form || null)
        }
    }

    function refresh() {
        if (available && !reading) {
            reading = true
            readers.filmList.fetch({module: "showcase", kind: "list"})
        }
    }

    function loadVoices() {
        if (available && !readingVoices) {
            readingVoices = true
            readers.filmVoices.fetch({module: "showcase", kind: "voices"})
        }
    }

    // Не повторяем создание при ошибке соединения. Если редакция пришла
    // вместе с отказом, она остаётся открытой для сверки и правки полей.
    function send(query) {
        if (busy || !available) {
            return
        }
        notice = ""
        problem = ""
        resume = false
        pending = Object.assign({module: "showcase"}, query)
        const request = query.kind === "result" ? Object.assign({}, pending, {kind: "open"}) : pending
        readers.filmEdit.fetch(request)
    }

    function open(id) {
        send({kind: "open", id})
    }

    // Сброс выбора относится только к каталогу, пока нет активного задания.
    // Непринятую правку можно оставить лишь отдельным действием в сообщении.
    function library() {
        if (!busy && !failed) {
            project = null
            selected = ""
            run = null
            problem = ""
            notice = ""
            resume = false
            refresh()
        }
    }

    // Во время создания новый проект ещё не имеет id. После первого
    // подтверждённого шага не повторяем создание, даже если отказал разбор.
    function apply(form, existing, analyze, replace) {
        if (!writable || (existing && (existing.id !== project?.id
                || existing.revision !== project?.revision))) {
            return false
        }
        if (!existing) {
            project = null
            selected = ""
            run = null
        }
        failed = null
        send({
            kind: analyze ? "prepare" : "save",
            form,
            replace,
            id: existing?.id || "",
            revision: existing?.revision || 0
        })
        reveal()
        return true
    }

    function saveScene(edit) {
        if (writable && scenes.some(item => item.id === edit.id)) {
            send({kind: "scene", id: project.id, revision: project.revision, edit})
        }
    }

    // Снимок взят из подтверждённого диалога, а не из последней открытой
    // карточки. Сервер сверит редакцию до обработки и перед публикацией.
    function attach(movie, sceneId, takeId) {
        if (!writable || failed || !soundAvailable) {
            return
        }
        selectProject(movie)
        selected = sceneId
        send({kind: "attach", id: movie.id, revision: movie.revision, sceneId, takeId})
        reveal()
    }

    function build() {
        if (canBuild) {
            send({kind: "build", id: project.id, revision: project.revision})
        }
    }

    function cancel() {
        if (canCancel) {
            watcher.send("cancel")
        }
    }

    // Учитываем запуски из другого окна и сохранённые до перезапуска клиента.
    // Состояние уже принятой сборки не заменяется более старой сводкой каталога.
    function restore() {
        if (!project || busy || resume || failed) {
            return
        }
        const active = overview?.buildRuns?.find(item => item.projectId === project.id
            && activeStates.includes(item.state))
        if (active && (run?.id !== active.id || run.sequence < active.sequence)) {
            follow(active)
        }
    }

    // Сцена сохраняет выделение при повторном чтении или правке проекта.
    // У другого ролика начинаем с первой сцены и сбрасываем прежний запуск.
    function selectProject(value) {
        if (project?.id !== value.id) {
            run = null
            selected = ""
            failed = null
        }
        project = value
        if (!scenes.some(item => item.id === selected)) {
            selected = scenes[0]?.id || ""
        }
    }

    // В ответе с ошибкой тоже может находиться обновлённая серверная версия.
    // Локальный текст остаётся доступен, пока человек не решит, какую оставить.
    function accept(page) {
        const sent = pending
        if (!sent) {
            return
        }
        pending = null
        if (page.project) {
            selectProject(page.project)
        }
        if (page.error) {
            problem = reason(page)
            if (sent.kind === "result") {
                resume = true
            }
            if (sent.form || sent.edit) {
                failed = sent
            }
            if (sent.kind === "build" || sent.form) {
                refresh()
            }
            return
        }
        if (page.run) {
            follow(page.run)
            return
        }
        if (sent.kind !== "open" && sent.kind !== "result") {
            failed = null
            notice = sent.kind === "prepare" ? labels.filmScriptReady
                : sent.kind === "attach" ? labels.soundAttached : labels.filmSaved
        }
        if (sent.kind === "result") {
            report()
        } else {
            restore()
        }
        if (sent.kind !== "open") {
            refresh()
        }
    }

    // Устойчивый идентификатор отделяет смену запуска от смены шага.
    // Повторный ответ не сбрасывает ход и не перезапускает таймер с нуля.
    function follow(next) {
        if (next.projectId !== project?.id || (watchId && watchId !== next.id)
                || (run?.id === next.id && run.sequence > next.sequence)) {
            return
        }
        run = next
        problem = ""
        if (activeStates.includes(next.state)) {
            watchId = next.id
            return
        }
        watchId = ""
        notice = ""
        if (available) {
            send({kind: "result", id: next.projectId})
        } else {
            resume = true
            problem = labels.offline
        }
    }

    // Итоговое состояние запуска и актуальность файла независимы.
    // После ошибки или отмены у пользователя может остаться предыдущее видео.
    function report() {
        if (run?.state === "succeeded") {
            notice = finalFile?.current ? labels.filmDone : labels.filmRefresh
        } else if (run?.state === "cancelled") {
            notice = labels.filmCancelled
        } else {
            problem = run?.error?.message || labels.filmStopped
        }
    }

    // Если пропала только карточка итога, повторяем её чтение. В остальных
    // случаях продолжаем наблюдать принятый запуск без повторной сборки.
    function reconnect() {
        if (!available || busy || !resume || !run || project?.id !== run.projectId) {
            return
        }

        resume = false
        problem = ""
        if (activeStates.includes(run.state)) {
            watchId = run.id
            watcher.send("poll")
        } else {
            send({kind: "result", id: project.id})
        }
    }

    // Отказаться от непереданных правок можно только явным действием.
    // Сразу после этого снова проверяем задания из каталога.
    function dismiss() {
        notice = ""
        problem = ""
        failed = null
        restore()
    }

    // Плеер и сохранение работают с одним опубликованным артефактом.
    // Внешний просмотр возможен только по отдельному нажатию пользователя.
    function download(kind, destination, play) {
        const item = kind === "mp4" ? finalFile?.video : finalFile?.subtitles
        if (!item || busy || demo || !available || (play ? kind !== "mp4" : !destination.toString())) {
            return
        }
        problem = ""
        notice = ""
        if (readers.filmFile.fetchFilm(project.id, item.id, kind, destination)) {
            file = {kind, play}
        } else {
            problem = labels.incompleteDownload
        }
    }

    // Смена подключения отзывает и скрытые страницы, и данные открытой формы.
    // На другой машине не должны появиться совпавшие id или данные старой задачи.
    function clear() {
        watchId = ""
        overview = null
        project = null
        voices = []
        run = null
        selected = ""
        pending = null
        failed = null
        file = null
        reading = false
        readingVoices = false
        resume = false
        notice = ""
        problem = ""
        listFailure = ""
        voiceFailure = ""
    }

    property Connections editor: Connections {
        target: studio.readers.filmEdit
        function onReceived(page) {
            studio.accept(page)
        }
    }

    property Connections catalog: Connections {
        target: studio.readers.filmList
        function onReceived(page) {
            if (!studio.reading) {
                return
            }
            studio.listFailure = page.error ? studio.reason(page) : ""
            if (!page.error) {
                studio.overview = page.overview
            }
            // Форма читает список синхронно при снятии признака загрузки.
            // Сначала публикуем варианты именно этого ответа.
            studio.reading = false
            if (!page.error) {
                studio.restore()
            }
        }
    }

    property Connections speakers: Connections {
        target: studio.readers.filmVoices
        function onReceived(page) {
            if (!studio.readingVoices) {
                return
            }
            studio.voiceFailure = page.error ? studio.reason(page) : ""
            studio.voices = page.voices || []
            studio.readingVoices = false
        }
    }

    property Connections files: Connections {
        target: studio.readers.filmFile
        function onReceived(page) {
            if (!studio.file) {
                return
            }
            const play = studio.file.play
            studio.file = null
            if (page.error) {
                studio.problem = studio.reason(page)
            } else if (play) {
                if (!studio.readers.filmFile.playFilm()) {
                    studio.problem = studio.labels.filmNoPlayer
                }
            } else {
                studio.notice = studio.labels.filmDownloaded
            }
        }
    }

    property OperationMonitor watcher: OperationMonitor {
        reader: studio.readers.filmWatch
        interval: studio.demo ? 650 : 1800
        request: studio.watchId ? {module: "showcase", id: studio.project.id, runId: studio.watchId} : null
        onReceived: page => {
            if (page.error) {
                studio.problem = studio.reason(page)
                studio.resume = true
                studio.watchId = ""
            } else {
                studio.follow(page.run)
            }
        }
    }
}
