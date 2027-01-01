import QtQuick
import "../../state"

QtObject {
    required property Catalog catalog
    required property var chat

    property string section: ""
    property string project: ""
    property string repo: ""
    property string worktree: ""
    property string editorText: ""
    property string task: ""
    property var boardTask: null
    property string modelKey: ""
    property string effort: ""
    property string speed: ""
    property string mode: ""

    readonly property var agent: catalog.modelByKey(modelKey)
    readonly property var selectableModes: (agent?.modes || []).filter(m => !m.requiresExplicitSelection)
    readonly property var workspace: catalog.project(project)
    readonly property string effectiveRepo: repo || catalog.primaryRepo(project)
    readonly property bool creating: section === "new"
    readonly property bool showAgent: creating || section === "options"
    readonly property bool showWorkspace: creating || section === "workspace"
    readonly property bool valid: !showAgent || (!!agent && (agent.modes?.length
        ? selectableModes.some(m => m.id === mode) : !mode))

    /**
     * При создании чата с сервером и в демо действует одна проверка Options.SupportedBy.
     * Если модель предлагает режимы, нужен один из них. Предпочитаем чтение
     * и исключаем из автоматического выбора права, требующие подтверждения.
     */
    function defaultMode() {
        const reading = selectableModes.find(m => /^read(-only)?$/.test(m.id))
        return reading?.id || selectableModes[0]?.id || ""
    }

    /**
     * Существующий чат сохраняет поддерживаемое усилие, а скорость переносится
     * в пределах одного исполнителя. Для нового чата заполняются исходные значения.
     */
    function choose(id) {
        const previousProvider = agent?.provider || chat.modelRef?.provider
        modelKey = id

        const speeds = agent?.chatSpeedModes || []
        if (creating || previousProvider !== agent?.provider || !speeds.includes(speed)) {
            speed = speeds.includes("standard") ? "standard" : ""
        }
        effort = !creating && agent?.efforts?.includes(effort) ? effort : ""
        mode = creating ? defaultMode() : ""
    }

    /**
     * Сохранённые права относятся только к точно совпавшей модели.
     * Режимы с обязательным явным выбором не наследуются ни при каких условиях.
     */
    function applyPreferences(preferences) {
        if (selectableModes.some(m => m.id === preferences.preferredMode)) {
            mode = preferences.preferredMode
        }
        if (agent?.efforts?.includes(preferences.preferredEffort)) {
            effort = preferences.preferredEffort
        }
        if (agent?.chatSpeedModes?.includes(preferences.preferredSpeed)) {
            speed = preferences.preferredSpeed
        }
    }

    /**
     * Предпочитаемая модель берётся первой. Если её нет в каталоге или для неё
     * нет допустимых прав, перебираем каталог до первой модели, с которой сервер
     * примет ход. Так новый чат создаётся одним нажатием на любом наборе
     * исполнителей, а не только с «удобной» первой моделью списка.
     */
    function chooseDefault(preferredKey, preferences) {
        const order = catalog.choices.map(option => option.id)
        const preferred = order.includes(preferredKey) ? preferredKey : ""
        const candidates = (preferred ? [preferred] : []).concat(order.filter(id => id !== preferred))
        for (const id of candidates) {
            choose(id)
            if (id === preferred) {
                applyPreferences(preferences)
            }
            if (valid) {
                return
            }
        }
        choose(preferred || order[0] || "")
    }

    /**
     * Для нового чата проект задаёт источник: выбранный слева, последний созданный
     * или явную команду редактора. Папка существующего чата живёт отдельно от прав,
     * чтобы не выполнять два перехода одним нажатием.
     */
    function prepare(kind, source, preferredKey, preferences = {}) {
        section = kind
        project = creating ? (source?.project || "") : chat.workdir?.projectId || ""
        repo = creating ? (source?.repo || "") : chat.workdir?.repoKey || ""
        worktree = creating ? source?.worktree || "" : chat.workdir?.worktreePath || ""
        editorText = creating ? source?.draft || "" : ""
        boardTask = creating ? source?.boardTask || null : null
        task = creating ? (source?.task || "") : String(chat.taskId || "")
        if (creating && source?.draftModel) {
            // Адресный черновик нельзя отдать другой модели, даже если исходная
            // исчезла, пока очередь ожидала окончания предыдущей записи.
            const exact = catalog.choices.some(item => item.id === source.draftModel)
            choose(exact ? source.draftModel : "")
            if (exact && source.draftModel === preferredKey) {
                applyPreferences(preferences)
            }
        } else if (creating) {
            chooseDefault(preferredKey, preferences)
        } else {
            modelKey = catalog.key(chat.modelRef)
            speed = chat.speed || ""
            effort = chat.effort || ""
            mode = chat.mode || ""
        }
    }

    /**
     * Смена проекта сбрасывает выбранный репозиторий. Имена репозиториев
     * могут совпадать у разных проектов и требуют явного выбора.
     */
    function chooseProject(id) {
        if (project === id) {
            return
        }
        project = id
        repo = ""
        worktree = ""
        editorText = ""
    }

    /**
     * Дополнительную папку связываем с явным ключом репозитория.
     * Контекст файла прежней копии нельзя отправлять в другую область.
     */
    function chooseTree(path) {
        if (path === worktree || task || !effectiveRepo) {
            return
        }
        if (path) {
            repo = effectiveRepo
        }
        worktree = path
        editorText = ""
    }

    /**
     * Шапке нового чата место работы известно до загрузки моделей. Неизменённый
     * выбор сохраняем целиком, а сравнение ведём по полному назначению. Вид пути,
     * явный ключ репозитория и копия отличают «Без проекта» от сохранённого path.
     */
    function workspaceOptions() {
        const options = {taskId: task || null}
        if (boardTask) {
            options.boardTask = boardTask
        }

        const saved = chat.workdir
        const target = project ? {
            kind: "project",
            projectId: project,
            repoKey: repo
        } : {kind: "grigdesk"}
        const same = !creating && saved?.kind === target.kind
            && (!project || (project === (saved?.projectId || "")
                && repo === (saved?.repoKey || "")
                && worktree === (saved?.worktreePath || "")))
        options.workdir = same && saved?.kind ? saved : target
        if (!same && worktree && project && repo) {
            options.workdir.worktreePath = worktree
        }
        return options
    }

    // Изменение модели и прав не должно затрагивать папку разговора.
    // При создании нового чата передаём оба набора параметров вместе.
    function options() {
        const options = showWorkspace ? workspaceOptions() : {}
        if (showAgent) {
            options.modelRef = {
                provider: agent.provider,
                model: agent.id
            }
            options.mode = mode
            options.speed = speed
            options.effort = effort
        }
        return options
    }
}
