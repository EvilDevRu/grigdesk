import QtQuick
import "../../state"

QtObject {
    id: session
    required property var surface
    readonly property var desk: surface.host.nav.desk
    readonly property var readers: desk.readers
    readonly property var labels: desk.labels
    readonly property var projects: desk.catalog.projects.filter(p => p.repos?.length > 0)
    property string project: ""
    property string repo: ""
    property string root: ""
    property var repos: []
    readonly property var trees: repos.find(r => r.key === repo)?.trees || []
    readonly property var tree: trees.find(t => t.path === root)
    readonly property var scope: chatScope(tree)
    property var treeDetails: []
    property string failure: ""
    property string operation: ""
    property string requestedPath: ""
    readonly property bool loadingDocument: opening.busy || diff.busy
    property bool initialized: false
    readonly property bool writing: saving.busy || action.busy
    readonly property bool ready: !!repo && !!root && (!!tree || files.tabs.length > 0)
    readonly property var files: surface.files
    readonly property var git: surface.git
    readonly property LanguageSupport support: LanguageSupport { session: surface.session }
    signal reset()
    signal refresh()
    signal reveal(string path)

    readonly property Channel overview: Channel { reader: session.readers.editorTrees }
    readonly property Channel registry: Channel { reader: session.readers.editorRepos }
    readonly property Channel folder: Channel { reader: session.readers.editorList }
    readonly property Channel opening: Channel { reader: session.readers.editorFile }
    readonly property Channel saving: Channel { reader: session.readers.editorSave }
    readonly property Channel watch: Channel { reader: session.readers.editorCheck }
    readonly property Channel status: Channel { reader: session.readers.editorGit }
    readonly property Channel diff: Channel { reader: session.readers.editorDiff }
    readonly property Channel partial: Channel { reader: session.readers.editorPartial }
    readonly property Channel action: Channel { reader: session.readers.editorAction }
    readonly property Channel history: Channel { reader: session.readers.editorHistory }
    readonly property Channel annotate: Channel { reader: session.readers.editorAnnotate }
    readonly property Channel marks: Channel { reader: session.readers.editorMarks }
    readonly property Channel search: Channel { reader: session.readers.editorSearch }
    readonly property Channel palette: Channel { reader: session.readers.editorPalette }
    readonly property Channel turn: Channel { reader: session.readers.editorTurn }
    readonly property Operation activeJob: Operation {
        registry: session.desk.operations
        running: session.writing
        label: session.labels[session.operation] || session.labels.editor
        description: session.repo
        symbol: "code"
        onActivate: session.surface.host.nav.section = "editor"
    }

    function fail(reason) {
        failure = reason
    }

    function request(channel, kind, args, done, failed = fail) {
        const query = Object.assign({module: "editor", kind, project, repo, root}, args)
        channel.start(query, done, failed)
    }

    /**
     * Файл и сравнение занимают одну область. Отменяем устаревшее чтение
     * и внутри канала, иначе новый выбор ждёт завершения предыдущего запроса.
     */
    function readDocument(kind, args, done) {
        const file = kind === "file"
        if (opening.busy) {
            opening.reset()
        }
        if (diff.busy) {
            diff.reset()
        }

        failure = ""
        requestedPath = args.path
        request(file ? opening : diff, kind, args, done)
    }

    /**
     * Вкладки принадлежат конкретной рабочей копии. Сначала закрываем
     * все прежние каналы чтения, затем объявляем новую область.
     */
    function clear() {
        treeDetails = []
        for (const channel of [overview, registry, folder, opening, watch, status, diff, partial,
                history, annotate, marks, search, palette, turn]) {
            channel.reset()
        }
        failure = ""
        reset()
        root = ""
    }

    /**
     * Берём папку выбранного чата при первом входе. Пропавшая дополнительная
     * копия требует нового выбора, переходить к основной молча опасно.
     */
    function initialize() {
        if (initialized || turn.busy || !projects.length) {
            return
        }
        initialized = true
        const workdir = desk.selected?.workdir
        const current = projects.find(p => p.id === workdir?.projectId)
        const id = (current || projects[0]).id
        const repo = current ? workdir.repoKey || desk.catalog.primaryRepo(id) : ""
        selectProject(id, repo, current ? workdir.worktreePath : "")
    }

    /**
     * Паспорт и стенд указывают конкретную копию. Стенд уже проверил путь
     * по свежему каталогу. Повторно читать его после смены раздела не нужно.
     */
    function openRepository(id, key, path, changes, catalog = null) {
        const panel = changes ? "git" : "files"
        if (project === id && repo === key && root === path && ready) {
            if (catalog) {
                repos = catalog
            }
            surface.showPanel(panel)
            return
        }
        change(() => {
            initialized = true
            surface.showPanel(panel)
            if (catalog) {
                files.sample = false
                project = id
                repos = catalog
                selectRepo(key, path)
            } else {
                selectProject(id, key, path)
            }
        })
    }

    /**
     * Учитываем явно указанный ключ репозитория даже при неполном каталоге.
     * Выбор первой доступной папки допустим только при отсутствии ключа.
     */
    function selectProject(id, key = "", path = "") {
        if (writing) {
            return
        }
        clear()
        project = id
        repos = []
        repo = ""
        request(registry, "repos", {}, data => {
            repos = data
            const chosen = key ? repos.find(r => r.key === key) : repos.find(r => r.trees.length)
            if (chosen) {
                selectRepo(chosen.key, path || "")
            } else {
                fail("editorNoRepo")
            }
        })
    }

    /**
     * При обновлении списка деревьев открытые документы остаются привязаны
     * к прежнему адресу. Исчезнувшая копия требует явного нового выбора.
     */
    function reloadTrees() {
        if (writing || registry.busy || !project) {
            return
        }

        failure = ""
        request(registry, "repos", {}, updateTrees)
    }

    /**
     * Один и тот же снимок питает список выбора и полку редактора.
     * Если папка исчезла, документы сохраняют привязку к прежнему пути.
     */
    function updateTrees(data) {
        repos = data

        if (!tree) {
            support.stop()
            fail("editorNoRepo")
        }
    }

    function defaultTree(items) {
        return items.find(t => t.registered) || items.find(t => t.main) || items[0]
    }

    /**
     * Адрес дополнительной копии должен совпасть с записью каталога целиком.
     * Без заданного адреса отдаём приоритет основной папке репозитория.
     */
    function selectRepo(id, path = "") {
        if (writing) {
            return
        }

        clear()
        repo = id

        const target = path ? trees.find(t => t.path === path) : defaultTree(trees)

        if (target) {
            root = target.path
            refresh()
        } else if (path) {
            fail("editorNoRepo")
        }
    }

    /**
     * Обычное обновление сохраняет вкладки. Если область ещё не определена,
     * повторяем чтение каталога того уровня, на котором произошёл отказ.
     */
    function reload() {
        if (writing) {
            return
        }
        failure = ""
        if (ready) {
            reloadTrees()
            refresh()
        } else if (project) {
            selectProject(project, repo, root)
        } else {
            desk.catalog.refreshWorkspace()
        }
    }

    /**
     * Сначала сопоставляем перечень с каталогом самого проекта. Фильтр
     * выбирает файлы по ответу, но не восстанавливает историческое состояние Git.
     */
    function showTurn(source) {
        if (writing) {
            fail("editorWriting")
            return
        }
        registry.reset()
        const resume = reason => {
            if (!ready) {
                initialized = false
                initialize()
            }
            fail(reason)
        }

        request(turn, "turn-files", source, result => {
            if (!result.groups.length) {
                resume("editorTurnEmpty")
                return
            }

            const first = result.groups[0]

            useGroup(Object.assign({project: source.project}, result), first, first.paths[0], true)
        }, resume)
    }

    /**
     * Переход между группами одного ответа может менять рабочую копию.
     * Показываем пути только после проверки несохранённых вкладок.
     */
    function useGroup(result, target, path, preview) {
        /**
         * Отзываем чтение предыдущего документа перед показом нового.
         * Прямой выбор имени открывает код даже при наличии изменений.
         */
        const present = () => {
            opening.reset()
            git.endReview()
            git.turn = result
            git.tab = "turn"
            surface.showPanel("git")
            surface.chatVisible = desk.logicalWidth >= surface.chatLimit

            if (preview) {
                git.turnPreview = path
                git.previewWhenReady()
            } else {
                files.open(path)
            }
        }

        if (result.project === project && target.repo === repo && target.root === root) {
            reload()
            present()
        } else {
            change(() => {
                initialized = true
                files.sample = false
                project = result.project
                repos = result.repos
                selectRepo(target.repo, target.root)
                present()
            })
        }
    }

    function prompt(title, body, accept, callback, destructive = false) {
        surface.confirmation.show(title, body, accept, callback, destructive)
    }

    /**
     * Действие меняет владельца открытых документов. Сначала завершаем
     * текущую запись или запрашиваем решение по несохранённым файлам.
     */
    function change(next) {
        if (writing) {
            fail("editorWriting")
        } else if (files.dirty) {
            prompt(labels.editorUnsaved, files.unsaved(), labels.editorDiscard, next)
        } else {
            next()
        }
    }

    /**
     * Каталог чата разрешает папку проекта и дополнительные деревья.
     * При регистрации дополнительной копии основная папка Git в него не входит.
     */
    function chatScope(row) {
        if (!row || (row.main && !row.registered)) {
            return null
        }
        return {
            project,
            repo,
            worktree: row.registered ? "" : row.path
        }
    }

    /**
     * Контекст попадает в черновик нового разговора. Для другой копии чат
     * создаётся сразу, текст отправляет сам пользователь.
     */
    function compose(draft = "") {
        const context = surface.host.context
        if (!ready || !context.canStartChat || (draft && context.writing)) {
            return
        }
        if (!scope) {
            fail(tree ? "treeChatProjectMain" : "treeUnavailable")
            return
        }
        surface.showChat()
        if (draft) {
            surface.host.events.editorDraft(Object.assign({draft}, scope))
        } else {
            surface.host.events.compose(scope)
        }
    }

    onProjectsChanged: Qt.callLater(initialize)
    Component.onCompleted: Qt.callLater(initialize)
}
