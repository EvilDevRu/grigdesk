import QtQuick
import "../../state"

QtObject {
    required property Catalog catalog
    required property bool localMode
    required property var chat

    property string section: ""
    property string project: ""
    property string repo: ""
    property string worktree: ""
    property string editorText: ""
    property string task: ""
    property string modelKey: ""
    property string effort: ""
    property string speed: ""
    property string mode: ""
    readonly property var agent: catalog.modelByKey(modelKey)
    readonly property var workspace: catalog.project(project)
    readonly property bool creating: section === "new"
    readonly property bool showAgent: creating || section === "options"
    readonly property bool showWorkspace: creating || section === "workspace"
    readonly property bool valid: !showAgent || (!!agent && (!(agent.modes || []).length
        || agent.modes.some(m => m.id === mode)))

    /**
     * Смена модели сбрасывает значения от предыдущего исполнителя.
     * Для настоящего каталога человек выбирает права явно.
     */
    function choose(id) {
        modelKey = id
        speed = agent?.chatSpeedModes?.includes("standard") ? "standard" : ""
        effort = ""
        mode = localMode ? "" : "read"
    }

    /**
     * Для нового чата учитывается текущий фильтр. Выбор папки существующего чата
     * живёт отдельно от прав, чтобы не выполнять два перехода одним нажатием.
     */
    function prepare(kind, source, projectFilter, preferredKey) {
        section = kind
        project = creating ? (source?.project ?? projectFilter) : chat.workdir?.projectId || ""
        repo = creating ? (source?.repo || "") : chat.workdir?.repoKey || ""
        worktree = creating ? source?.worktree || "" : ""
        editorText = creating ? source?.draft || "" : ""
        task = creating ? (source?.task || "") : String(chat.taskId || "")
        if (creating) {
            const preferred = catalog.modelByKey(preferredKey)
            choose(catalog.key(preferred || catalog.models[0]))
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
     * Формируем параметры только для выбранной операции. При сохранении
     * рабочего каталога без смены проекта сохраняем исходный вид пути.
     */
    function options() {
        const options = {}
        if (showWorkspace) {
            options.taskId = task || null
            const saved = chat.workdir
            const same = !creating && project === (saved?.projectId || "")
                && repo === (saved?.repoKey || "")
            options.workdir = same && saved?.kind ? saved : project ? {
                kind: "project",
                projectId: project,
                repoKey: repo
            } : {kind:"grigdesk"}
            if (creating && worktree && project && repo) {
                options.workdir.worktreePath = worktree
            }
        }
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
