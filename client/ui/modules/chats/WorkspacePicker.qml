pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../state"
import "../../services"
import "../../theme"

/**
 * Один компактный выбор рабочей области разговора: проект, папка или задача.
 * В каждый момент виден один список, а запись в чат уходит только после
 * конечного выбора (или одного точечного подтверждения внизу списка).
 */
Popup {
    id: picker

    required property var desk
    readonly property var labels: desk.labels
    readonly property var chat: desk.selected || ({})
    readonly property var catalog: desk.catalog
    readonly property var currentWorkdir: workspaceModel.normalized(chat.workdir)
    readonly property string taskId: workspaceModel.taskId(chat)
    readonly property bool hasTask: !!taskId
    readonly property bool allowed: !!desk.chatId && desk.chatId === chatId
        && desk.connected && desk.session.editable && !desk.session.busy
    readonly property bool revisionMatches: (desk.selected?.revision || 0) === revision
    readonly property bool interactive: allowed && revisionMatches && !writing && !checking
    readonly property bool busy: writing || checking
    readonly property var overlay: desk.Overlay.overlay
    readonly property real edge: Skin.space.md
    readonly property real roomWidth: overlay.width / scale
    readonly property real roomHeight: overlay.height / scale

    readonly property string currentProject: currentWorkdir.kind === "project"
        ? currentWorkdir.projectId : ""
    readonly property string folderTabProject: {
        if (currentProject && (catalog.project(currentProject)?.repos?.length || 0) > 0) {
            return currentProject
        }
        if (viewProject && (catalog.project(viewProject)?.repos?.length || 0) > 0) {
            return viewProject
        }
        const first = (catalog.projects || []).find(entry => !entry.archivedAt
            && (entry.repos?.length || 0) > 0)
        return first?.id || ""
    }
    readonly property var viewRepos: {
        const info = catalog.project(viewProject)
        return (info?.repos || []).map(entry => entry.key).filter(key => !!key)
    }
    readonly property string activeQuery: mode === "project" ? projectQuery
        : mode === "folder" ? folderQuery : taskQuery
    readonly property bool searchVisible: mode !== "project" || (catalog.projects || []).length > 3
    readonly property string searchPlaceholder: mode === "project" ? labels.workspaceProjectSearch
        : mode === "folder" ? labels.workspaceFolderSearch : labels.workspaceTaskSearch
    readonly property bool showTaskPriority: hasTask && (mode === "project" || mode === "folder")
    readonly property bool folderMode: mode === "folder"
    readonly property bool showCreate: folderMode && !pending && !checking
    readonly property bool canCreate: interactive && !hasTask && !!viewProject
        && !!targetRepo && viewRepos.includes(targetRepo)
    readonly property string blockedHint: !desk.connected ? labels.offline
        : chat.archived ? labels.workspaceArchived
        : !desk.session.editable ? labels.workspaceBusy
        : !revisionMatches ? labels.expired : ""

    property bool writing: false
    property bool checking: false
    property var attempt: null
    property var pending: null
    property var reconcile: null
    property string failure: ""
    property string mode: "project"
    property string viewProject: ""
    property string targetRepo: ""
    property bool folderFromProject: false
    property string projectQuery: ""
    property string folderQuery: ""
    property string taskQuery: ""
    property string chatId: ""
    property real revision: 0
    property Item owner: null
    property var trees: []
    property string treesProject: ""
    property string treesKey: ""
    property bool treesLoading: false
    property bool treesLoaded: false
    property string treesFailure: ""
    property var treeCache: ({})
    property int treesGeneration: 0
    property int createGeneration: 0
    property var createCheck: null
    property bool held: false
    property bool rowsDirty: false
    property bool reconcileQueued: false
    property bool revealRequested: false

    readonly property var rows: mode === "project" ? buildProjectRows()
        : mode === "folder" ? buildFolderRows() : buildTaskRows()
    readonly property real listHeight: {
        if (!rows.length) {
            return Skin.sizes.workspaceEmpty
        }
        let total = 0
        for (const row of rows) {
            total += rowHeight(row.rowType)
        }
        return Math.min(total, Skin.sizes.workspaceList)
    }
    readonly property bool listBusy: rows.length === 0
        && (catalog.workspaceFetching || (folderMode && treesLoading))
    readonly property bool listFiltered: rows.length === 0 && !!activeQuery.trim()
    readonly property string listEmptyText: mode === "project" ? labels.projectEmpty
        : mode === "folder" ? labels.workspaceNoFolders : labels.workspaceNoTasks
    readonly property bool catalogError: !!catalog.workspaceError
    readonly property bool treeError: folderMode && !!treesFailure
    readonly property bool currentTreeMissing: folderMode
        && currentWorkdir.kind === "project" && currentWorkdir.projectId === viewProject
        && !!currentWorkdir.worktreePath && treesLoaded && !treesLoading && !treesFailure
        && !trees.some(tree => tree.path === currentWorkdir.worktreePath
            && tree.repoKey === (currentWorkdir.repoKey || catalog.primaryRepo(viewProject)))
    readonly property bool multipleRepos: viewRepos.length > 1
    readonly property string treeRetryText: labels[treesFailure] || labels.treeUnavailable

    objectName: "workspacePicker"

    WorkspaceModel {
        id: workspaceModel
    }
    Channel {
        id: channel
        reader: picker.desk.readers.chatTrees
    }

    parent: overlay
    modal: false
    dim: false
    focus: true
    scale: Skin.zoom
    transformOrigin: Popup.TopLeft
    padding: Skin.space.sm
    width: Math.min(Skin.sizes.workspacePickerWidth, roomWidth - edge * 2)
    height: Math.min(contents.implicitHeight + padding * 2, roomHeight - edge * 2)
    closePolicy: (busy || desk.newTree?.visible) ? Popup.CloseOnEscape
        : Popup.CloseOnEscape | Popup.CloseOnPressOutside
    background: PopupSurface {
        radius: Skin.radius.menu
    }

    /**
     * Подставляем прежний поиск выбранного режима без синхронного изменения
     * списка: сама смена режима и фильтра по-прежнему сбрасывает подтверждение.
     */
    function syncSearch() {
        searchGuard = true
        search.text = activeQuery
        searchGuard = false
    }

    /**
     * Умный вход компактной строки и меню: задача при привязке, иначе папка
     * свободного проекта с репозиторием, иначе список проектов.
     */
    function smartMode() {
        if (hasTask) {
            return "task"
        }
        if (currentWorkdir.kind === "project"
                && workspaceModel.effectiveRepo(currentWorkdir, catalog.primaryRepo(currentProject))) {
            return "folder"
        }
        return "project"
    }

    /**
     * Открываем выбор из конкретной кнопки шапки. Новое открытие начинает
     * с чистого поиска и заново проверяет каталог, а повторное нажатие закрывает.
     */
    function show(trigger, requested) {
        const next = !requested || requested === "smart" ? smartMode() : requested
        if (visible && owner === trigger && mode === next) {
            close()
            return
        }
        owner = trigger
        chatId = desk.chatId
        revision = desk.selected?.revision || 0
        failure = ""
        pending = null
        attempt = null
        reconcile = null
        createCheck = null
        writing = false
        checking = false
        held = false
        folderFromProject = false
        projectQuery = ""
        folderQuery = ""
        taskQuery = ""
        treeCache = ({})
        trees = []
        treesProject = ""
        treesKey = ""
        treesLoaded = false
        treesLoading = false
        treesFailure = ""
        ++treesGeneration
        ++createGeneration
        channel.reset()
        mode = next
        if (mode === "folder") {
            let project = currentProject
            if (!(catalog.project(project)?.repos?.length || 0)) {
                project = folderTabProject
            }
            viewProject = project
            targetRepo = currentWorkdir.kind === "project" && currentWorkdir.projectId === project
                ? workspaceModel.effectiveRepo(currentWorkdir, catalog.primaryRepo(project))
                : catalog.primaryRepo(project)
        } else {
            viewProject = currentProject || folderTabProject
            targetRepo = catalog.primaryRepo(viewProject)
        }
        syncSearch()
        open()
        position()
        activateRows(true)
        if (mode === "folder") {
            reloadTrees(false)
        }
        focusInitial()
    }

    /**
     * Сброс подключения или уход со страницы закрывает выбор и отзывает
     * незавершённые чтения и ожидающие колбэки создания ворктри.
     */
    function reset() {
        channel.reset()
        ++treesGeneration
        ++createGeneration
        if (visible) {
            close()
        } else {
            clearState()
        }
    }

    /**
     * Закрытие очищает выбор, подтверждение и токены ожидания. Уже отправленная
     * запись остаётся в ChatSession, но её поздний ответ не изменит новое окно.
     */
    function clearState() {
        pending = null
        attempt = null
        reconcile = null
        createCheck = null
        writing = false
        checking = false
        held = false
        failure = ""
        owner = null
    }

    /**
     * Возврат к списку проектов сохраняет набранный в нём поиск. Папка
     * другого проекта закрывается отдельно и не меняет сам разговор.
     */
    function returnToProjects() {
        if (busy) {
            return
        }
        folderFromProject = false
        mode = "project"
        pending = null
        failure = ""
        syncSearch()
        activateRows(true)
        focusInitial()
    }

    /**
     * Вкладка режима меняет только видимый список: поиск каждого режима
     * сохраняется, подтверждение сбрасывается, команда на сервер не уходит.
     */
    function setMode(next) {
        if (busy || next === mode) {
            return
        }
        if (next === "folder") {
            if (!viewProject || !(catalog.project(viewProject)?.repos?.length || 0)) {
                viewProject = folderTabProject
                targetRepo = catalog.primaryRepo(viewProject)
            }
            if (!viewRepos.includes(targetRepo)) {
                targetRepo = catalog.primaryRepo(viewProject) || viewRepos[0] || ""
            }
        }
        createCheck = null
        folderFromProject = false
        mode = next
        pending = null
        failure = ""
        syncSearch()
        activateRows(true)
        if (next === "folder") {
            reloadTrees(false)
        }
        focusInitial()
    }

    /**
     * Стрелка проекта открывает папки другого проекта без промежуточной
     * смены чата и запоминает, что возврат должен сохранить поиск проектов.
     */
    function openProjectFolder(id) {
        if (busy || !id) {
            return
        }
        const info = catalog.project(id)
        if (!info || info.archivedAt || !(info.repos?.length || 0)) {
            return
        }
        if (viewProject !== id) {
            folderQuery = ""
        }
        viewProject = id
        folderFromProject = true
        targetRepo = currentWorkdir.kind === "project" && currentWorkdir.projectId === id
            ? workspaceModel.effectiveRepo(currentWorkdir, catalog.primaryRepo(id))
            : catalog.primaryRepo(id)
        if (!viewRepos.includes(targetRepo)) {
            targetRepo = catalog.primaryRepo(id) || viewRepos[0] || ""
        }
        createCheck = null
        mode = "folder"
        pending = null
        failure = ""
        syncSearch()
        activateRows(true)
        reloadTrees(false)
        focusInitial()
    }

    /**
     * Фильтр сужает только видимый список и сбрасывает устаревшее
     * подтверждение; текст поиска и выбранный чат не записываются.
     */
    function selectQuery(value) {
        if (busy) {
            return
        }
        if (mode === "project") {
            projectQuery = value
        } else if (mode === "folder") {
            folderQuery = value
        } else {
            taskQuery = value
        }
        pending = null
        failure = ""
        list.currentIndex = -1
        activateRows(false)
        Qt.callLater(() => {
            if (picker.visible && !picker.busy && list.currentIndex < 0) {
                list.currentIndex = picker.firstSelectableIndex()
            }
        })
    }

    /**
     * Целевой репозиторий создания ворктри меняется прямо здесь и не
     * переключает чат и не отправляет команду workspace.
     */
    function chooseCreateRepo(key) {
        if (busy) {
            return
        }
        targetRepo = key
        pending = null
        failure = ""
    }

    function position() {
        if (!overlay) {
            return
        }
        let left = (roomWidth - width) / 2
        let top = (roomHeight - height) / 2
        if (owner && owner.visible && !Skin.touch) {
            const offset = owner.mapToItem(overlay, 0, 0)
            left = offset.x / scale
            top = offset.y / scale + owner.height / scale + edge
            if (top + height > roomHeight - edge) {
                const above = offset.y / scale - height - edge
                top = above >= edge ? above : Math.max(edge, roomHeight - edge - height)
            }
        }
        x = Math.round(Math.max(edge, Math.min(left, roomWidth - edge - width)) * scale)
        y = Math.round(Math.max(edge, Math.min(top, roomHeight - edge - height)) * scale)
    }

    /**
     * На компьютере фокус сразу в поиске, на телефоне клавиатура не
     * открывается без касания: фокус остаётся у списка.
     */
    function focusInitial() {
        Qt.callLater(() => {
            if (!picker.visible) {
                return
            }
            if (picker.searchVisible && !Skin.touch) {
                search.forceActiveFocus()
            } else {
                list.forceActiveFocus()
            }
        })
    }

    /**
     * Высота строки зависит от её вида, чтобы список проекта, папки и задачи
     * договаривался о видимой области и не прыгал при обновлении.
     */
    function rowHeight(type) {
        if (type === "header") {
            return Skin.sizes.workspaceHeader
        }
        if (type === "project" || type === "currentPath") {
            return Skin.sizes.workspaceProjectRow
        }
        if (type === "tree" || type === "missingTree") {
            return Skin.sizes.workspaceTreeRow
        }
        return Skin.sizes.workspaceRow
    }

    /**
     * Устойчивое имя строки для оконных проверок строится по данным папки,
     * ветки или задачи, а не по текущему индексу видимого списка.
     */
    function objectNameFor(type, id, repoKey, path) {
        if (type === "header") {
            return "workspace-header-" + id
        }
        if (type === "empty") {
            return "workspace-empty"
        }
        if (type === "noProject") {
            return "workspace-noProject"
        }
        if (type === "currentPath") {
            return "workspace-currentPath"
        }
        if (type === "project") {
            return "workspace-project-" + id
        }
        if (type === "repo") {
            return "workspace-repo-" + id
        }
        if (type === "tree") {
            return "workspace-tree-" + repoKey + "-" + path
        }
        if (type === "missingTree") {
            return "workspace-tree-missing-" + repoKey + "-" + path
        }
        if (type === "unlink") {
            return "workspace-unlink"
        }
        if (type === "task") {
            return "workspace-task-" + id
        }
        return "workspace-row"
    }

    function rowData(data) {
        return Object.assign({
            rowKey: "", rowType: "", rowId: "", rowTitle: "", rowSubtitle: "",
            rowPath: "", rowRepoKey: "", rowBranch: "", rowBadge: "", rowProfile: "",
            rowPinLabel: "", rowDescription: "",
            rowCurrent: false, rowEnabled: true, rowArrow: false, rowPin: false,
            rowPinned: false, rowMissing: false
        }, data)
    }

    /**
     * Проекты получают основной репозиторий по умолчанию. Текущий проект
     * остаётся в списке даже при неполном каталоге, но архивный не предлагается.
     */
    function buildProjectRows() {
        const result = []
        const query = projectQuery.trim()
        const current = currentWorkdir
        if (current.kind === "path" && (!query || workspaceModel.matchText(query, [current.path]))) {
            result.push(rowData({
                rowKey: "path-current", rowType: "currentPath", rowId: current.path,
                rowTitle: current.path, rowSubtitle: labels.workspaceCurrentPath,
                rowCurrent: true, rowEnabled: true,
                rowDescription: labels.workspaceCurrentPath + " · " + current.path
            }))
        }
        if (!query) {
            result.push(rowData({
                rowKey: "grigdesk", rowType: "noProject", rowId: "grigdesk",
                rowTitle: labels.noProject, rowSubtitle: labels.workspaceHomeFolder,
                rowCurrent: current.kind === "grigdesk", rowEnabled: true,
                rowDescription: labels.noProject + " · " + labels.workspaceHomeFolder
            }))
        }
        const currentId = current.kind === "project" ? current.projectId : ""
        const projects = (catalog.projects || []).filter(entry => !entry.archivedAt
            && (entry.repos?.length || 0) > 0)
        const present = !!currentId && projects.some(entry => entry.id === currentId)
        if (currentId && !present) {
            const info = catalog.project(currentId)
            const title = info?.title || currentId
            if (!query || workspaceModel.matchProject({title: title, id: currentId}, query)) {
                result.push(projectRow(currentId, title, info?.repos || [], true, false))
            }
        }
        for (const entry of projects) {
            if (query && !workspaceModel.matchProject(entry, query)) {
                continue
            }
            result.push(projectRow(entry.id, entry.title || entry.id, entry.repos || [],
                entry.id === currentId, true))
        }
        return result
    }

    /**
     * Строка проекта несёт основной репозиторий второй строкой и отдельную
     * стрелку папок; активный проект отмечается один раз.
     */
    function projectRow(id, title, repos, current, allowArrow) {
        const primary = catalog.primaryRepo(id)
        const subtitle = primary && primary !== title ? primary : ""
        return rowData({
            rowKey: "project:" + id, rowType: "project", rowId: id, rowTitle: title,
            rowSubtitle: subtitle, rowCurrent: current,
            rowArrow: allowArrow && repos.length > 0, rowEnabled: true,
            rowDescription: title + (subtitle ? " · " + subtitle : "")
        })
    }

    /**
     * Зарегистрированные репозитории видны сразу из каталога. Ворктри
     * добавляются после отдельного чтения, а сохранённая копия не теряется,
     * пока Git ещё не ответил или каталог неполон.
     */
    function buildFolderRows() {
        const result = []
        const projectId = viewProject
        const info = catalog.project(projectId)
        const primary = catalog.primaryRepo(projectId)
        const query = folderQuery.trim()
        const current = currentWorkdir
        const sameProject = current.kind === "project" && current.projectId === projectId
        const keys = (info?.repos || []).map(entry => entry.key).filter(key => !!key)
        if (sameProject && !current.worktreePath) {
            const saved = current.repoKey || primary
            if (saved && !keys.includes(saved)) {
                keys.unshift(saved)
            }
        }
        const repoRows = []
        if (sameProject && !current.worktreePath && !current.repoKey && !primary) {
            repoRows.push(rowData({
                rowKey: "repo:default", rowType: "repo", rowId: "",
                rowTitle: labels.workspaceDefaultRepo, rowBadge: labels.projectDefaultRole,
                rowCurrent: true, rowEnabled: true,
                rowDescription: labels.workspaceDefaultRepo
            }))
        }
        for (const key of keys) {
            const isPrimary = key === primary
            const currentRow = isPrimary
                ? workspaceModel.defaultRepoCurrent(current, projectId, primary)
                : workspaceModel.repoCurrent(current, projectId, key, primary)
            if (!workspaceModel.matchRepo(key, isPrimary ? labels.projectDefaultRole : "", query)) {
                continue
            }
            const explicitPrimary = isPrimary && currentRow
                && sameProject && !current.worktreePath && current.repoKey === key
            const pinLabel = explicitPrimary ? labels.workspaceFollowProject
                : labels.workspacePinRepo.replace("{repo}", key)
            repoRows.push(rowData({
                rowKey: "repo:" + key, rowType: "repo", rowId: key, rowTitle: key,
                rowBadge: isPrimary ? labels.projectDefaultRole : "",
                rowCurrent: currentRow, rowEnabled: true,
                rowPin: isPrimary && keys.length > 1, rowPinned: explicitPrimary,
                rowPinLabel: pinLabel,
                rowDescription: key + (isPrimary ? " · " + labels.projectDefaultRole : "")
            }))
        }

        const treeRows = []
        for (const tree of trees) {
            if (!keys.includes(tree.repoKey)) {
                continue
            }
            if (!workspaceModel.matchTree(tree, query)) {
                continue
            }
            const currentRow = workspaceModel.treeCurrent(current, projectId, tree.repoKey, tree.path)
            const title = tree.branch || tree.name || workspaceModel.baseName(tree.path)
            treeRows.push(rowData({
                rowKey: "tree:" + tree.repoKey + ":" + tree.path, rowType: "tree",
                rowId: tree.path, rowRepoKey: tree.repoKey, rowBranch: tree.branch || "",
                rowPath: tree.path, rowTitle: title, rowSubtitle: tree.repoKey,
                rowCurrent: currentRow, rowEnabled: currentRow || !hasTask,
                rowDescription: title + " · " + tree.repoKey + " · " + tree.path
            }))
        }
        if (sameProject && current.worktreePath) {
            const savedRepo = current.repoKey || primary
            const exists = trees.some(tree => tree.path === current.worktreePath
                && tree.repoKey === (current.repoKey || primary))
            if (!exists) {
                const loading = treesLoading || !treesLoaded || !!treesFailure
                    || catalog.workspaceFetching
                const title = workspaceModel.baseName(current.worktreePath)
                const description = title + " · " + savedRepo + " · " + current.worktreePath
                if (!query || workspaceModel.matchText(query, [title, savedRepo, current.worktreePath])) {
                    treeRows.unshift(rowData({
                        rowKey: "tree:" + savedRepo + ":" + current.worktreePath,
                        rowType: loading ? "tree" : "missingTree",
                        rowId: current.worktreePath, rowRepoKey: savedRepo,
                        rowPath: current.worktreePath, rowTitle: title, rowSubtitle: savedRepo,
                        rowCurrent: true, rowEnabled: true, rowMissing: !loading,
                        rowDescription: loading ? description : description + " · " + labels.treeNotFound
                    }))
                }
            }
        }

        if (repoRows.length) {
            result.push(rowData({
                rowKey: "header:repos", rowType: "header", rowId: "repos",
                rowTitle: labels.workspaceRepos
            }))
            result.push(...repoRows)
        }
        if (treeRows.length) {
            result.push(rowData({
                rowKey: "header:trees", rowType: "header", rowId: "trees",
                rowTitle: labels.worktrees
            }))
            result.push(...treeRows)
        }
        return result
    }

    /**
     * Задачи показывают ID строкой и текущую привязку отдельной первой
     * строкой отвязки. Профиль задачи не подменяет её проект и не фильтрует список.
     */
    function buildTaskRows() {
        const result = []
        const query = taskQuery.trim()
        const current = taskId
        if (current) {
            result.push(rowData({
                rowKey: "unlink", rowType: "unlink", rowId: current,
                rowTitle: labels.workspaceUnlinkTask.replace("{id}", current),
                rowEnabled: true,
                rowDescription: labels.workspaceUnlinkTask.replace("{id}", current)
            }))
        }
        const tasks = catalog.tasks || []
        const found = !!current && tasks.some(task => String(task.id ?? "") === current)
        if (current && !found) {
            result.push(rowData({
                rowKey: "task:" + current, rowType: "task", rowId: current,
                rowTitle: "#" + current, rowSubtitle: labels.workspaceTaskMissing,
                rowCurrent: true, rowEnabled: true,
                rowDescription: "#" + current + " · " + labels.workspaceTaskMissing
            }))
        }
        let matched = 0
        for (const task of tasks) {
            const id = String(task.id ?? "")
            if (query && !workspaceModel.matchTask(task, query)) {
                continue
            }
            ++matched
            const title = workspaceModel.taskLabel(task)
            result.push(rowData({
                rowKey: "task:" + id, rowType: "task", rowId: id, rowTitle: title,
                rowProfile: String(task.profile || ""),
                rowCurrent: id === current, rowEnabled: true,
                rowDescription: title + (task.profile ? " · " + task.profile : "")
            }))
        }
        if (query && !matched && !(current && !found)) {
            result.push(rowData({
                rowKey: "empty", rowType: "empty", rowId: "empty",
                rowTitle: labels.noMatch
            }))
        }
        return result
    }

    /**
     * Обновление модели откладывается на следующий цикл и не выполняется
     * во время нажатия или перетаскивания, чтобы не перехватить клик.
     */
    function scheduleReconcile() {
        rowsDirty = true
        if (held || list.moving || list.dragging || reconcileQueued) {
            return
        }
        reconcileQueued = true
        Qt.callLater(() => {
            reconcileQueued = false
            if (picker.rowsDirty && !picker.held && !list.moving && !list.dragging) {
                picker.reconcileNow()
            }
        })
    }

    /**
     * После отпускания указателя применяем отложенное обновление списка,
     * если ответ каталога пришёл во время взаимодействия.
     */
    function resumeReconcile() {
        if (rowsDirty && !held && !list.moving && !list.dragging) {
            scheduleReconcile()
        }
    }

    /**
     * Обновляем строки по устойчивому ключу вместо замены модели целиком:
     * пришедший ответ Git не сбрасывает прокрутку и не перестраивает клик.
     */
    function reconcileNow() {
        rowsDirty = false
        const desired = rows
        for (let i = 0; i < desired.length; ++i) {
            const entry = desired[i]
            let index = i
            while (index < rowModel.count && rowModel.get(index).rowKey !== entry.rowKey) {
                ++index
            }
            if (index === rowModel.count) {
                rowModel.insert(i, entry)
            } else {
                if (index !== i) {
                    rowModel.move(index, i, 1)
                }
                rowModel.set(i, entry)
            }
        }
        if (rowModel.count > desired.length) {
            rowModel.remove(desired.length, rowModel.count - desired.length)
        }
        if (list.currentIndex >= rowModel.count) {
            list.currentIndex = rowModel.count ? rowModel.count - 1 : -1
        }
        if (list.currentIndex < 0 && rowModel.count) {
            list.currentIndex = firstSelectableIndex()
        }
        if (revealRequested) {
            revealRequested = false
            revealCurrent()
        }
    }

    /**
     * Перестройка списка режима с прокруткой к текущей строке только по
     * явному действию пользователя, без автопрыжка при ответе Git.
     */
    function activateRows(reveal) {
        revealRequested = reveal
        scheduleReconcile()
        Qt.callLater(() => {
            if (!picker.visible) {
                return
            }
            if (picker.rowsDirty && !picker.held && !list.moving && !list.dragging) {
                picker.reconcileNow()
            }
            if (reveal && picker.revealRequested) {
                picker.revealRequested = false
                picker.revealCurrent()
            }
        })
    }

    function isSelectable(index) {
        if (index < 0 || index >= rowModel.count) {
            return false
        }
        const row = rowModel.get(index)
        return row.rowType !== "header" && row.rowType !== "empty" && row.rowEnabled
    }

    /**
     * Первая доступная строка пропускает заголовки групп и пустые
     * сообщения поиска, чтобы Enter сразу выбирал конечный вариант.
     */
    function firstSelectableIndex() {
        for (let i = 0; i < rowModel.count; ++i) {
            if (isSelectable(i)) {
                return i
            }
        }
        return rowModel.count ? 0 : -1
    }

    /**
     * Стрелки ходят только по доступным строкам, пропуская заголовки,
     * и удерживают выбранную строку в видимой части списка.
     */
    function moveSelection(delta) {
        const count = rowModel.count
        if (!count) {
            return
        }
        let index = list.currentIndex < 0 ? (delta > 0 ? -1 : count) : list.currentIndex
        for (let step = 0; step < count; ++step) {
            index = (index + delta + count) % count
            if (isSelectable(index)) {
                list.currentIndex = index
                list.positionViewAtIndex(index, ListView.Contain)
                return
            }
        }
    }

    /**
     * Начальная прокрутка находит отмеченную текущую строку; если её нет,
     * список остаётся на начале и не меняет навигационное выделение.
     */
    function revealCurrent() {
        for (let i = 0; i < rowModel.count; ++i) {
            if (rowModel.get(i).rowCurrent) {
                list.currentIndex = i
                list.positionViewAtIndex(i, ListView.Contain)
                return true
            }
        }
        return false
    }

    function activateFirst() {
        const index = firstSelectableIndex()
        if (index >= 0) {
            activateIndex(index)
        }
    }

    /**
     * Клик или Enter по строке либо закрывает окно для текущего значения,
     * либо строит конечное назначение и передаёт его правилу подтверждения.
     */
    function activateIndex(index) {
        if (!interactive || index < 0 || index >= rowModel.count) {
            return
        }
        const row = rowModel.get(index)
        if (!row || !row.rowEnabled || row.rowType === "header" || row.rowType === "empty") {
            return
        }
        list.currentIndex = index
        failure = ""
        if (row.rowCurrent) {
            close()
            return
        }
        if (row.rowType === "noProject") {
            selectWorkdir(workspaceModel.destinationGrigdesk(), row)
        } else if (row.rowType === "project") {
            selectWorkdir(workspaceModel.destinationProject(row.rowId), row)
        } else if (row.rowType === "repo") {
            const primary = catalog.primaryRepo(viewProject)
            selectWorkdir(workspaceModel.destinationRepo(viewProject, row.rowId,
                row.rowId !== primary), row)
        } else if (row.rowType === "tree") {
            if (hasTask) {
                return
            }
            selectWorkdir(workspaceModel.destinationTree(viewProject, row.rowRepoKey,
                row.rowPath), row)
        } else if (row.rowType === "unlink") {
            selectTask("", row)
        } else if (row.rowType === "task") {
            if (row.rowId === taskId) {
                close()
                return
            }
            selectTask(row.rowId, row)
        }
    }

    /**
     * Компактное действие у основного репозитория явно закрепляет его ключ
     * или возвращает пустой repoKey, не меняя остальные поля выбора.
     */
    function activatePin(row) {
        if (!interactive || !row || !row.rowPin) {
            return
        }
        const primary = catalog.primaryRepo(viewProject)
        const explicitPrimary = row.rowPinned
        selectWorkdir(workspaceModel.destinationRepo(viewProject, primary, !explicitPrimary), row)
    }

    /**
     * Находит строку по устойчивому ключу для проверок и отложенных
     * действий, не полагаясь на индекс после обновления каталога.
     */
    function activateRowKey(key) {
        for (let i = 0; i < rowModel.count; ++i) {
            if (rowModel.get(i).rowKey === key) {
                activateIndex(i)
                return
            }
        }
    }

    /**
     * Один итоговый выбор. Обычные проект и репозиторий применяются сразу,
     * а путь, задача, ворктри и резервное назначение получают одно подтверждение.
     */
    function selectWorkdir(target, row) {
        if (!interactive) {
            return
        }
        if (workspaceModel.same(currentWorkdir, target)) {
            close()
            return
        }
        const pathReplacement = currentWorkdir.kind === "path"
        const fromTree = workspaceModel.hasWorktree(currentWorkdir)
        const toTree = workspaceModel.hasWorktree(target)
        const projectId = target.kind === "project" ? target.projectId : ""
        const targetRepos = projectId ? (catalog.project(projectId)?.repos?.length || 0) : 0
        const folder = workspaceModel.folderLabel(target, catalog, branchForTarget(target, row), labels)
        const destination = workspaceModel.destinationLabel(target, catalog, labels)
        const notes = []
        let actionLabel = ""
        let title = destination
        if (hasTask) {
            notes.push(labels.workspaceTaskPriority)
            actionLabel = labels.workspaceApplyAfterUnlink
            title = labels.workspaceTaskAfterUnlink.replace("{folder}", destination)
        }
        if (pathReplacement) {
            notes.push(labels.workspacePathReplacement.replace("{folder}", destination))
            if (!hasTask) {
                actionLabel = labels.workspaceGoTo.replace("{folder}", folder)
            }
        }
        if (fromTree || toTree) {
            if (toTree && targetRepos > 1) {
                notes.push(labels.treeChatSingle)
            } else if (!toTree && fromTree && targetRepos > 1) {
                notes.push(labels.treeChatProject)
            }
            if (!hasTask && !pathReplacement) {
                actionLabel = labels.workspaceGoTo.replace("{folder}", folder)
                title = labels.workspaceGoTo.replace("{folder}", folder)
            }
        }
        if (!title) {
            title = destination
        }
        if (!actionLabel) {
            actionLabel = labels.workspaceGoTo.replace("{folder}", folder)
        }
        if (!hasTask && !pathReplacement && !fromTree && !toTree) {
            pending = null
            startWrite(target, "", row?.rowKey || "")
            return
        }
        propose(target, hasTask ? taskId : "", row?.rowKey || "", title, notes, actionLabel)
    }

    function branchForTarget(target, row) {
        if (row?.rowType === "tree" || row?.rowType === "missingTree") {
            return row.rowBranch || ""
        }
        return ""
    }

    /**
     * Одно подтверждение собирает конечное назначение, причину и глагол
     * действия. Фокус переходит на кнопку только после обработки клика.
     */
    function propose(target, nextTask, rowKey, title, notes, actionLabel) {
        pending = {
            key: rowKey,
            target: workspaceModel.copy(target),
            taskId: nextTask ? String(nextTask) : null,
            title: title,
            notes: notes,
            actionLabel: actionLabel,
            mode: mode
        }
        failure = ""
        Qt.callLater(() => {
            if (picker.visible && picker.pending) {
                confirmButton.forceActiveFocus()
            }
        })
    }

    /**
     * Привязка, смена и отвязка задачи меняют только taskId. Сохранённая
     * папка остаётся прежней, а при отвязке именно она снова начинает действовать.
     */
    function selectTask(next, row) {
        if (!interactive) {
            return
        }
        const current = taskId
        if ((next || "") === current) {
            close()
            return
        }
        const saved = workspaceModel.copy(currentWorkdir)
        const folder = workspaceModel.destinationLabel(saved, catalog, labels)
        const notes = []
        let title = ""
        let actionLabel = ""
        let rowKey = row?.rowKey || ""
        if (next) {
            const task = (catalog.tasks || []).find(entry => String(entry.id ?? "") === String(next))
            title = task ? workspaceModel.taskLabel(task) : "#" + next
            notes.push(labels.workspaceTaskPriority)
            actionLabel = current ? labels.workspaceSwitchTask.replace("{id}", String(next))
                : labels.workspaceBindTask.replace("{id}", String(next))
            rowKey = "task:" + next
        } else {
            title = labels.workspaceUnlinkTask.replace("{id}", current)
            notes.push(labels.workspaceTaskAfterUnlink.replace("{folder}", folder))
            actionLabel = labels.workspaceUnlinkAction
            rowKey = "unlink"
        }
        propose(saved, next ? String(next) : null, rowKey, title, notes, actionLabel)
    }

    /**
     * Подтверждение ещё раз проверяет доступность и отсутствие записи,
     * затем передаёт единственную команду workspace в ChatSession.
     */
    function confirmPending() {
        if (!pending || !interactive || writing || checking) {
            return
        }
        const item = pending
        pending = null
        startWrite(item.target, item.taskId || "", item.key)
    }

    /**
     * Единственная запись в чат проверяет соединение, доступность, исходный
     * чат и ревизию, захваченную при открытии, до вызова штатной команды.
     */
    function startWrite(target, nextTask, rowKey) {
        if (!allowed || !revisionMatches || writing || checking || desk.session.busy) {
            failure = blockedHint || labels.workspaceBusy
            return false
        }
        const token = {
            chatId: desk.chatId,
            revision: desk.selected?.revision || 0,
            rowKey: rowKey || "",
            target: workspaceModel.copy(target),
            taskId: nextTask ? String(nextTask) : null
        }
        attempt = token
        writing = true
        failure = ""
        desk.session.perform("workspace", {
            options: workspaceModel.options(token.taskId, token.target)
        })
        if (attempt !== token) {
            return true
        }
        const action = desk.session.action
        if (!action || action.kind !== "workspace" || action.chatId !== token.chatId) {
            attempt = null
            writing = false
            failure = labels.workspaceWriteFailed
            return false
        }
        return true
    }

    /**
     * Причина ошибки показывается подписью из общего каталога, а неизвестный
     * код не маскируется успехом и получает общее объяснение.
     */
    function messageFor(reason) {
        if (!reason) {
            return labels.invalid
        }
        return labels[reason] || labels.invalid
    }

    /**
     * Квитанция и ошибка считаются результатом лишь собственной отправки:
     * чужой сигнал не закрывает заново открытое меню и не показывает чужой отказ.
     */
    function committed(kind) {
        if (kind !== "workspace" || !writing || !attempt) {
            return
        }
        if (desk.session.action) {
            return
        }
        attempt = null
        writing = false
        pending = null
        failure = ""
        close()
    }

    function failed(reason, saved) {
        if (!writing || !attempt) {
            return
        }
        if (desk.session.action) {
            return
        }
        const token = attempt
        attempt = null
        writing = false
        pending = null
        if ((reason === "offline" || reason === "invalid") && token.chatId === desk.chatId
                && desk.connected) {
            reconcile = token
            checking = true
            failure = labels.workspaceUnconfirmed
            reconcileTimeout.restart()
            desk.session.refresh(desk.chatId)
            return
        }
        failure = messageFor(reason)
    }

    /**
     * После неоднозначного ответа сверяем применённое назначение с новым
     * снимком разговора и не отправляем повторную запись автоматически.
     */
    function checkReconcile() {
        if (!checking || !reconcile) {
            return
        }
        if (desk.chatId !== reconcile.chatId) {
            checking = false
            reconcile = null
            reconcileTimeout.stop()
            return
        }
        const applied = workspaceModel.same(desk.selected?.workdir, reconcile.target)
            && workspaceModel.taskId(desk.selected) === (reconcile.taskId || "")
        if (applied) {
            checking = false
            reconcile = null
            reconcileTimeout.stop()
            pending = null
            failure = ""
            close()
            return
        }
        if (desk.session.ready) {
            checking = false
            reconcile = null
            reconcileTimeout.stop()
            revision = desk.selected?.revision || 0
            failure = labels.workspaceUnconfirmed
        }
    }

    /**
     * Смена чата, архива или ревизии отменяет устаревшее подтверждение;
     * шапка при этом не меняется оптимистически до квитанции.
     */
    function selectedChanged() {
        if (!visible) {
            return
        }
        if (desk.chatId !== chatId) {
            close()
            return
        }
        if (checking) {
            checkReconcile()
            return
        }
        if (writing) {
            return
        }
        if (desk.selected?.archived) {
            close()
            return
        }
        const now = desk.selected?.revision || 0
        if (now !== revision) {
            revision = now
            if (pending) {
                pending = null
                failure = labels.expired
            }
        }
    }

    /**
     * Каталог ворктри проекта читается одним запросом на проект; кэш
     * сохраняет ответ при переходах между режимами до нового открытия окна.
     */
    function reloadTrees(force) {
        const projectId = viewProject
        const repos = viewRepos
        if (!projectId || !repos.length) {
            trees = []
            treesProject = projectId
            treesKey = ""
            treesLoaded = true
            treesLoading = false
            treesFailure = ""
            return
        }
        const key = projectId + "\u0000" + repos.join("\u0000")
        if (!force && treesLoading && treesProject === projectId && treesKey === repos.join("\u0000")) {
            return
        }
        if (!force && treeCache[key]) {
            const cached = treeCache[key]
            trees = cached.rows
            treesProject = projectId
            treesKey = repos.join("\u0000")
            treesLoaded = true
            treesLoading = false
            treesFailure = cached.error || ""
            if (!cached.error) {
                consumeCreateCheck(projectId, repos)
            }
            return
        }
        const generation = ++treesGeneration
        treesLoading = true
        treesFailure = ""
        treesProject = projectId
        treesKey = repos.join("\u0000")
        treesLoaded = false
        trees = []
        channel.start({
            module: "editor",
            kind: "chat-project-worktrees",
            project: projectId,
            repos: repos
        }, result => {
            if (generation !== treesGeneration || !picker.visible || picker.viewProject !== projectId) {
                return
            }
            const rows = result && typeof result.length === "number"
                ? Array.from(result) : []
            picker.trees = rows
            picker.treesLoading = false
            picker.treesLoaded = true
            picker.treesFailure = ""
            const cache = Object.assign({}, picker.treeCache)
            cache[key] = {rows: rows, error: "", loaded: true}
            picker.treeCache = cache
            picker.consumeCreateCheck(projectId, repos)
        }, reason => {
            if (generation !== treesGeneration || !picker.visible || picker.viewProject !== projectId) {
                return
            }
            picker.trees = []
            picker.treesLoading = false
            picker.treesLoaded = true
            picker.treesFailure = reason || "treeUnavailable"
            const cache = Object.assign({}, picker.treeCache)
            cache[key] = {rows: [], error: picker.treesFailure, loaded: true}
            picker.treeCache = cache
        })
    }

    /**
     * Повтор чтения ворктри явно обходит кэш ошибки и не трогает
     * сохранённую папку чата до подтверждённого выбора.
     */
    function retryTrees() {
        if (busy) {
            return
        }
        failure = ""
        reloadTrees(true)
    }

    function createTree() {
        if (!canCreate) {
            return
        }
        const project = viewProject
        const repo = targetRepo
        const current = currentWorkdir
        const base = current.kind === "project" && current.projectId === project
            && workspaceModel.effectiveRepo(current, catalog.primaryRepo(project)) === repo
            ? (current.worktreePath || "") : ""
        const generation = ++createGeneration
        const originChat = desk.chatId
        const originRevision = desk.selected?.revision || 0
        failure = ""
        pending = null
        desk.newTree.show(project, repo, "choose", row => {
            if (generation !== createGeneration || !picker.visible || picker.mode !== "folder"
                    || picker.viewProject !== project || picker.desk.chatId !== originChat
                    || (picker.desk.selected?.revision || 0) !== originRevision) {
                return
            }
            if (!row || !row.path || row.main) {
                picker.reloadTrees(true)
                return
            }
            picker.createCheck = {
                project: project,
                repo: repo,
                path: String(row.path),
                generation: generation
            }
            picker.reloadTrees(true)
        }, base)
    }

    /**
     * После создания копии верим только повторному чтению каталога чата.
     * Найденная строка один раз предлагает переход; отмена оставляет всё как есть.
     */
    function consumeCreateCheck(projectId, repos) {
        if (!createCheck || createCheck.project !== projectId) {
            return
        }
        const check = createCheck
        if (!repos.includes(check.repo)) {
            createCheck = null
            return
        }
        const tree = trees.find(entry => entry.repoKey === check.repo && entry.path === check.path)
        createCheck = null
        if (!tree) {
            failure = labels.treeNotFound
            return
        }
        if (workspaceModel.treeCurrent(currentWorkdir, projectId, tree.repoKey, tree.path)) {
            return
        }
        const subject = tree.branch || tree.name || workspaceModel.baseName(tree.path)
        const notes = []
        if ((catalog.project(projectId)?.repos?.length || 0) > 1) {
            notes.push(labels.treeChatSingle)
        }
        pending = {
            key: "tree:" + tree.repoKey + ":" + tree.path,
            target: workspaceModel.copy(workspaceModel.destinationTree(projectId,
                tree.repoKey, tree.path)),
            taskId: hasTask ? taskId : null,
            title: labels.workspaceGoTo.replace("{folder}", subject),
            notes: notes,
            actionLabel: labels.workspaceGoTo.replace("{folder}", subject),
            mode: "folder",
            fromCreate: true
        }
        failure = ""
        Qt.callLater(() => {
            if (picker.visible && picker.pending) {
                confirmButton.forceActiveFocus()
            }
        })
    }

    /**
     * Известная ветка берётся из открытого редактора или уже прочитанного
     * каталога копий; неизвестная ветка не подменяется выдуманным именем.
     */
    function titleFor(id, key, path) {
        const scope = desk.editorScope
        if (scope?.project === id && scope.repo === key) {
            const info = (desk.treeDetails || []).find(row => path ? row.path === path : row.registered)
            if (info?.branch) {
                return info.branch
            }
        }
        const local = treesProject === id
            ? trees.find(tree => tree.path === path && tree.repoKey === key) : null
        return local?.branch || ""
    }

    /**
     * После обновления каталога сохраняем просматриваемый проект и целевую
     * папку, подставляя доступный репозиторий только при его отсутствии.
     */
    function ensureProjectState() {
        if (mode === "folder" && !viewProject) {
            viewProject = folderTabProject
        }
        if (viewProject && !viewRepos.includes(targetRepo)) {
            targetRepo = currentWorkdir.kind === "project" && currentWorkdir.projectId === viewProject
                ? workspaceModel.effectiveRepo(currentWorkdir, catalog.primaryRepo(viewProject))
                : catalog.primaryRepo(viewProject)
            if (!viewRepos.includes(targetRepo)) {
                targetRepo = viewRepos[0] || ""
            }
        }
    }

    property bool searchGuard: false

    onOpened: {
        position()
        reconcileNow()
        if (revealRequested) {
            revealRequested = false
            revealCurrent()
        }
        focusInitial()
    }
    onRowsChanged: scheduleReconcile()
    onHeightChanged: position()
    onWidthChanged: position()
    onRoomWidthChanged: position()
    onRoomHeightChanged: position()
    onSearchVisibleChanged: {
        if (!searchVisible && projectQuery) {
            projectQuery = ""
            syncSearch()
            scheduleReconcile()
        }
    }
    onClosed: {
        channel.reset()
        ++treesGeneration
        ++createGeneration
        clearState()
        if (owner && owner.visible) {
            const target = owner
            owner = null
            target.forceActiveFocus()
        } else {
            owner = null
        }
    }

    property Timer reconcileTimeout: Timer {
        interval: 4000
        onTriggered: {
            if (!picker.checking) {
                return
            }
            picker.checking = false
            picker.reconcile = null
            picker.revision = picker.desk.selected?.revision || 0
            picker.failure = picker.labels.workspaceUnconfirmed
        }
    }
    property Connections catalogWatch: Connections {
        target: picker.catalog
        function onProjectsChanged() {
            if (!picker.visible) {
                return
            }
            picker.scheduleReconcile()
            if (picker.mode === "folder") {
                picker.ensureProjectState()
                picker.reloadTrees(false)
            }
        }
        function onTasksChanged() {
            if (picker.visible) {
                picker.scheduleReconcile()
            }
        }
        function onWorkspaceFetchingChanged() {
            if (picker.visible) {
                picker.scheduleReconcile()
            }
        }
        function onWorkspaceErrorChanged() {
            if (picker.visible) {
                picker.scheduleReconcile()
            }
        }
    }
    property Connections deskWatch: Connections {
        target: picker.desk
        function onChatIdChanged() {
            if (picker.visible && picker.chatId !== picker.desk.chatId) {
                picker.close()
            }
        }
        function onConnectedChanged() {
            if (picker.visible && !picker.desk.connected) {
                picker.close()
            }
        }
    }
    property Connections sessionWatch: Connections {
        target: picker.desk.session
        function onSelectedChanged() {
            picker.selectedChanged()
        }
        function onReadyChanged() {
            picker.checkReconcile()
        }
        function onCommitted(kind) {
            picker.committed(kind)
        }
        function onFailed(reason, saved) {
            picker.failed(reason, saved)
        }
    }
    property Connections dialogWatch: Connections {
        target: picker.desk.newTree
        function onVisibleChanged() {
            if (!picker.desk.newTree.visible) {
                picker.held = false
                picker.resumeReconcile()
            }
        }
    }

    contentItem: ColumnLayout {
        id: contents
        objectName: "workspace-content"
        // Состояние выбора для оконных проверок без доступа к закрытому Popup.
        readonly property string pickerMode: picker.mode
        readonly property bool pickerPending: !!picker.pending
        readonly property bool pickerWriting: picker.writing
        readonly property string pickerViewProject: picker.viewProject
        readonly property int pickerRowCount: picker.rows.length
        readonly property string pickerNoteText: picker.pending?.notes?.join("\n") || ""
        readonly property string pickerFailure: picker.failure
        readonly property bool pickerTreesLoading: picker.treesLoading
        readonly property string pickerTreesFailure: picker.treesFailure
        readonly property var pickerTreesValue: picker.trees
        readonly property string pickerTreeKey: picker.treesKey
        readonly property string pickerCreateCheckValue: picker.createCheck
            ? JSON.stringify(picker.createCheck) : ""
        spacing: Skin.space.xs

        Keys.onEscapePressed: event => {
            event.accepted = true
            picker.close()
        }

        RowLayout {
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.md
            Layout.rightMargin: Skin.space.xs
            Layout.topMargin: Skin.space.xs
            spacing: Skin.space.micro
            Repeater {
                model: ["project", "folder", "task"]
                DeskButton {
                    id: modeButton
                    required property string modelData
                    objectName: "workspace-mode-" + modelData
                    readonly property string modeLabel: modelData === "folder"
                        ? picker.labels.workspaceFolder : picker.labels[modelData]
                    text: modeLabel
                    tabStyle: true
                    flatStyle: true
                    selected: picker.mode === modelData
                    font.pixelSize: Skin.text.caption
                    labelWeight: Skin.text.medium
                    enabled: !picker.busy && (modelData !== "folder" || !!picker.folderTabProject)
                    onClicked: picker.setMode(modelData)
                }
            }
            Item { Layout.fillWidth: true }
            DeskButton {
                objectName: "workspace-close"
                description: picker.labels.close
                symbol: "close"
                flatStyle: true
                onClicked: picker.close()
            }
        }

        RowLayout {
            visible: picker.folderMode
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.md
            Layout.rightMargin: Skin.space.md
            spacing: Skin.space.sm
            DeskButton {
                objectName: "workspace-back-projects"
                visible: picker.folderFromProject
                description: picker.labels.projectBack
                symbol: "back"
                flatStyle: true
                onClicked: picker.returnToProjects()
            }
            Glyph {
                name: "folder"
                size: Skin.sizes.iconSmall
                ink: Skin.colors.muted
            }
            Caption {
                objectName: "workspace-project-title"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: picker.catalog.project(picker.viewProject)?.title || picker.viewProject
                font.weight: Skin.text.strong
                elide: Text.ElideRight
            }
        }

        Search {
            id: search
            objectName: "workspace-search"
            visible: picker.searchVisible
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.md
            Layout.rightMargin: Skin.space.md
            placeholderText: picker.searchPlaceholder
            clearLabel: picker.labels.clear
            clearOnEscape: false
            font.pixelSize: Skin.text.label
            enabled: !picker.busy
            onTextChanged: {
                if (!picker.searchGuard && !picker.busy) {
                    picker.selectQuery(text)
                }
            }
            onAccepted: picker.activateFirst()
            Keys.onDownPressed: event => {
                event.accepted = true
                picker.moveSelection(1)
                list.forceActiveFocus()
            }
            Keys.onUpPressed: event => {
                event.accepted = true
                picker.moveSelection(-1)
                list.forceActiveFocus()
            }
        }

        Caption {
            objectName: "workspace-loading"
            visible: picker.catalog.workspaceFetching
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.md
            Layout.rightMargin: Skin.space.md
            text: picker.labels.loading
            color: Skin.colors.muted
            font.pixelSize: Skin.text.caption
        }
        Caption {
            objectName: "workspace-task-priority"
            visible: picker.showTaskPriority
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.md
            Layout.rightMargin: Skin.space.md
            text: picker.labels.workspaceTaskPriority
            color: Skin.colors.muted
            wrapMode: Text.Wrap
            elide: Text.ElideNone
            font.pixelSize: Skin.text.caption
            lineHeight: Skin.text.reading
        }
        Caption {
            objectName: "workspace-blocked"
            visible: !!picker.blockedHint && !picker.busy
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.md
            Layout.rightMargin: Skin.space.md
            text: picker.blockedHint
            color: Skin.colors.warn
            wrapMode: Text.Wrap
            elide: Text.ElideNone
            font.pixelSize: Skin.text.caption
            lineHeight: Skin.text.reading
        }
        RowLayout {
            objectName: "workspace-catalog-error"
            visible: picker.catalogError
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.md
            Layout.rightMargin: Skin.space.md
            spacing: Skin.space.sm
            Caption {
                Layout.fillWidth: true
                text: picker.labels.workspaceCatalogError
                color: Skin.colors.warn
                wrapMode: Text.Wrap
                elide: Text.ElideNone
                font.pixelSize: Skin.text.caption
                lineHeight: Skin.text.reading
            }
            DeskButton {
                objectName: "workspace-catalog-retry"
                text: picker.labels.retry
                flatStyle: true
                onClicked: picker.catalog.refreshWorkspace()
            }
        }
        RowLayout {
            objectName: "workspace-trees-error"
            visible: picker.treeError
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.md
            Layout.rightMargin: Skin.space.md
            spacing: Skin.space.sm
            Caption {
                Layout.fillWidth: true
                text: picker.treeRetryText
                color: Skin.colors.warn
                wrapMode: Text.Wrap
                elide: Text.ElideNone
                font.pixelSize: Skin.text.caption
                lineHeight: Skin.text.reading
            }
            DeskButton {
                objectName: "workspace-trees-retry"
                text: picker.labels.retry
                flatStyle: true
                enabled: !picker.busy
                onClicked: picker.retryTrees()
            }
        }
        Caption {
            objectName: "workspace-tree-missing"
            visible: picker.currentTreeMissing
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.md
            Layout.rightMargin: Skin.space.md
            text: picker.labels.treeNotFound
            color: Skin.colors.warn
            wrapMode: Text.Wrap
            elide: Text.ElideNone
            font.pixelSize: Skin.text.caption
            lineHeight: Skin.text.reading
        }
        Caption {
            objectName: "workspace-trees-loading"
            visible: picker.folderMode && picker.treesLoading
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.md
            Layout.rightMargin: Skin.space.md
            text: picker.labels.workspaceTreesLoading
            color: Skin.colors.muted
            font.pixelSize: Skin.text.caption
        }

        Item {
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.preferredHeight: picker.listHeight
            Layout.minimumHeight: 0
            implicitHeight: picker.listHeight

            ListView {
                id: list
                objectName: "workspace-list"
                anchors.fill: parent
                visible: picker.rows.length > 0
                clip: true
                boundsBehavior: Flickable.StopAtBounds
                activeFocusOnTab: true
                ScrollBar.vertical: ScrollBar {}
                model: ListModel {
                    id: rowModel
                }
                Keys.onDownPressed: event => {
                    event.accepted = true
                    picker.moveSelection(1)
                }
                Keys.onUpPressed: event => {
                    event.accepted = true
                    picker.moveSelection(-1)
                }
                Keys.onReturnPressed: event => {
                    event.accepted = true
                    picker.activateIndex(list.currentIndex)
                }
                Keys.onEnterPressed: event => {
                    event.accepted = true
                    picker.activateIndex(list.currentIndex)
                }
                Keys.onEscapePressed: event => {
                    event.accepted = true
                    picker.close()
                }
                onMovingChanged: {
                    if (!moving) {
                        picker.resumeReconcile()
                    }
                }
                onDraggingChanged: {
                    if (!dragging) {
                        picker.resumeReconcile()
                    }
                }
                delegate: Item {
                    id: rowItem
                    required property int index
                    required property string rowKey
                    required property string rowType
                    required property string rowId
                    required property string rowTitle
                    required property string rowSubtitle
                    required property string rowPath
                    required property string rowRepoKey
                    required property string rowBranch
                    required property string rowBadge
                    required property string rowProfile
                    required property string rowPinLabel
                    required property string rowDescription
                    required property bool rowCurrent
                    required property bool rowEnabled
                    required property bool rowArrow
                    required property bool rowPin
                    required property bool rowPinned
                    required property bool rowMissing

                    readonly property bool header: rowType === "header"
                    readonly property bool emptyRow: rowType === "empty"
                    readonly property bool selectable: !header && !emptyRow
                    readonly property bool navigated: list.activeFocus && list.currentIndex === index
                    readonly property bool pendingTarget: !!picker.pending
                        && picker.pending.key === rowKey
                    readonly property bool rowWriting: picker.writing && !!picker.attempt
                        && picker.attempt.rowKey === rowKey
                    readonly property bool isTree: rowType === "tree" || rowType === "missingTree"
                    readonly property bool isProject: rowType === "project"
                    readonly property bool projectHasArrow: isProject && rowArrow
                    readonly property bool repoHasPin: rowType === "repo" && rowPin
                    readonly property bool checkCurrent: rowCurrent
                    readonly property bool trailing: projectHasArrow || repoHasPin

                    objectName: picker.objectNameFor(rowType, rowId, rowRepoKey, rowPath)
                    width: list.width
                    height: picker.rowHeight(rowType)
                    Accessible.role: Accessible.ListItem
                    Accessible.name: rowDescription || rowTitle
                    Accessible.checked: rowCurrent

                    Caption {
                        visible: rowItem.header || rowItem.emptyRow
                        anchors.fill: parent
                        anchors.leftMargin: Skin.space.md
                        anchors.rightMargin: Skin.space.md
                        verticalAlignment: Text.AlignVCenter
                        horizontalAlignment: rowItem.emptyRow ? Text.AlignHCenter : Text.AlignLeft
                        text: rowItem.rowTitle
                        color: Skin.colors.muted
                        font.pixelSize: Skin.text.caption
                        font.weight: rowItem.header ? Skin.text.strong : Skin.text.regular
                        elide: Text.ElideRight
                    }

                    AbstractButton {
                        id: main
                        readonly property string type: rowItem.rowType
                        visible: rowItem.selectable
                        anchors.left: parent.left
                        anchors.top: parent.top
                        anchors.bottom: parent.bottom
                        anchors.right: trailingRow.visible ? trailingRow.left : parent.right
                        enabled: rowItem.rowEnabled && picker.interactive
                        hoverEnabled: true
                        focusPolicy: Qt.NoFocus
                        activeFocusOnTab: false
                        Accessible.name: rowItem.rowDescription || rowItem.rowTitle
                        Accessible.checked: rowItem.rowCurrent
                        Accessible.selected: rowItem.pendingTarget
                        ToolTip.visible: hovered && (rowItem.isTree
                            || rowItem.rowDescription !== rowItem.rowTitle)
                        ToolTip.text: Format.tooltip(rowItem.rowDescription || rowItem.rowTitle)
                        ToolTip.delay: Skin.motion.hint
                        onPressed: picker.held = true
                        onReleased: {
                            picker.held = false
                            picker.resumeReconcile()
                        }
                        onCanceled: {
                            picker.held = false
                            picker.resumeReconcile()
                        }
                        onClicked: picker.activateIndex(rowItem.index)
                        background: ActionSurface {
                            control: main
                            selected: rowItem.pendingTarget
                            focused: rowItem.navigated
                        }
                        contentItem: RowLayout {
                            spacing: Skin.space.row
                            Avatar {
                                visible: rowItem.isProject
                                Layout.leftMargin: Skin.space.xs
                                Layout.alignment: Qt.AlignVCenter
                                project: rowItem.rowId
                                title: rowItem.rowTitle
                                icon: picker.catalog.project(rowItem.rowId)?.icon || ""
                                size: Skin.sizes.avatarSmall
                            }
                            Glyph {
                                visible: !rowItem.isProject
                                name: rowItem.rowCurrent ? "check"
                                    : rowItem.rowType === "noProject" || rowItem.rowType === "repo"
                                        || rowItem.rowType === "currentPath" ? "folder"
                                    : rowItem.rowType === "unlink" ? "close"
                                    : rowItem.isTree ? "branch" : "task"
                                ink: rowItem.rowCurrent ? (rowItem.rowMissing
                                    ? Skin.colors.warn : Skin.colors.accent) : Skin.colors.muted
                                size: Skin.sizes.iconSmall
                            }
                            ColumnLayout {
                                Layout.fillWidth: true
                                Layout.minimumWidth: 0
                                spacing: Skin.space.micro
                                RowLayout {
                                    Layout.fillWidth: true
                                    spacing: Skin.space.sm
                                    Caption {
                                        Layout.fillWidth: true
                                        Layout.minimumWidth: 0
                                        text: rowItem.rowTitle
                                        color: rowItem.rowCurrent ? Skin.colors.accent : Skin.colors.ink
                                        font.pixelSize: Skin.text.label
                                        font.weight: rowItem.rowCurrent ? Skin.text.strong
                                            : Skin.text.regular
                                        elide: rowItem.rowType === "currentPath"
                                            ? Text.ElideMiddle : Text.ElideRight
                                    }
                                    Caption {
                                        visible: rowItem.isTree && !!rowItem.rowSubtitle
                                        text: rowItem.rowSubtitle
                                        color: Skin.colors.muted
                                        font.pixelSize: Skin.text.caption
                                        elide: Text.ElideRight
                                    }
                                    Badge {
                                        visible: !!rowItem.rowBadge
                                        labelText: rowItem.rowBadge
                                        tone: Skin.colors.muted
                                        subtle: true
                                    }
                                    Glyph {
                                        visible: rowItem.isProject && rowItem.rowCurrent
                                        name: "check"
                                        ink: Skin.colors.accent
                                        size: Skin.sizes.iconSmall
                                    }
                                }
                                Caption {
                                    Layout.fillWidth: true
                                    Layout.minimumWidth: 0
                                    visible: rowItem.isTree ? true : !!rowItem.rowSubtitle
                                    text: rowItem.isTree ? rowItem.rowPath : rowItem.rowSubtitle
                                    color: rowItem.rowMissing ? Skin.colors.warn : Skin.colors.muted
                                    font.pixelSize: Skin.text.caption
                                    elide: Text.ElideMiddle
                                }
                            }
                            Glyph {
                                visible: rowItem.rowWriting
                                name: "loader"
                                ink: Skin.colors.accent
                                size: Skin.sizes.iconSmall
                                RotationAnimation on rotation {
                                    running: rowItem.rowWriting && Skin.motion.spin > 0
                                    loops: Animation.Infinite
                                    from: 0
                                    to: 360
                                    duration: Skin.motion.spin
                                }
                            }
                        }
                    }

                    Row {
                        id: trailingRow
                        visible: rowItem.trailing
                        anchors.right: parent.right
                        anchors.rightMargin: Skin.space.xs
                        anchors.verticalCenter: parent.verticalCenter
                        spacing: 0
                        DeskButton {
                            objectName: "workspace-project-folder-" + rowItem.rowId
                            visible: rowItem.projectHasArrow
                            symbol: "right"
                            description: picker.labels.workspaceChooseFolderIn
                            flatStyle: true
                            enabled: picker.interactive
                            onClicked: picker.openProjectFolder(rowItem.rowId)
                        }
                        DeskButton {
                            objectName: "workspace-repo-pin-" + rowItem.rowId
                            visible: rowItem.repoHasPin
                            symbol: rowItem.rowPinned ? "refresh" : "pin"
                            description: rowItem.rowPinLabel
                            flatStyle: true
                            enabled: picker.interactive
                            onClicked: picker.activatePin(rowItem)
                        }
                    }
                }
            }
            StateMessage {
                objectName: "workspace-state"
                anchors.centerIn: parent
                width: parent.width - Skin.space.xl * 2
                visible: picker.rows.length === 0
                labels: picker.labels
                busy: picker.listBusy
                filtered: picker.listFiltered
                emptyText: picker.listEmptyText
            }
        }

        Caption {
            objectName: "workspace-error"
            visible: !!picker.failure
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.md
            Layout.rightMargin: Skin.space.md
            text: picker.failure
            color: Skin.colors.warn
            wrapMode: Text.Wrap
            elide: Text.ElideNone
            font.pixelSize: Skin.text.caption
            lineHeight: Skin.text.reading
        }
        Caption {
            objectName: "workspace-checking"
            visible: picker.checking
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.md
            Layout.rightMargin: Skin.space.md
            text: picker.labels.workspaceChecking
            color: Skin.colors.muted
            wrapMode: Text.Wrap
            elide: Text.ElideNone
            font.pixelSize: Skin.text.caption
            lineHeight: Skin.text.reading
        }

        ColumnLayout {
            objectName: "workspace-confirm-panel"
            visible: !!picker.pending
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.md
            Layout.rightMargin: Skin.space.md
            Layout.bottomMargin: Skin.space.sm
            spacing: Skin.space.sm
            Caption {
                objectName: "workspace-confirm-title"
                Layout.fillWidth: true
                text: picker.pending?.title || ""
                font.weight: Skin.text.strong
                wrapMode: Text.Wrap
                elide: Text.ElideNone
                lineHeight: Skin.text.reading
            }
            Repeater {
                model: picker.pending?.notes || []
                Caption {
                    required property string modelData
                    Layout.fillWidth: true
                    text: modelData
                    color: Skin.colors.muted
                    font.pixelSize: Skin.text.caption
                    wrapMode: Text.Wrap
                    elide: Text.ElideNone
                    lineHeight: Skin.text.reading
                }
            }
            RowLayout {
                Layout.fillWidth: true
                Item { Layout.fillWidth: true }
                DeskButton {
                    id: confirmButton
                    objectName: "workspace-confirm"
                    primary: true
                    text: picker.pending?.actionLabel || ""
                    enabled: picker.interactive && !picker.writing && !picker.checking
                    onClicked: picker.confirmPending()
                }
            }
        }

        ColumnLayout {
            objectName: "workspace-create-panel"
            visible: picker.showCreate
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.md
            Layout.rightMargin: Skin.space.md
            Layout.bottomMargin: Skin.space.sm
            spacing: Skin.space.xs
            Caption {
                visible: picker.multipleRepos
                Layout.fillWidth: true
                text: picker.labels.workspaceCreateTarget
                color: Skin.colors.muted
                font.pixelSize: Skin.text.caption
            }
            Flickable {
                visible: picker.multipleRepos && picker.viewRepos.length > 0
                Layout.fillWidth: true
                Layout.preferredHeight: Skin.sizes.button
                clip: true
                contentWidth: repoTargets.implicitWidth
                contentHeight: repoTargets.implicitHeight
                boundsBehavior: Flickable.StopAtBounds
                Row {
                    id: repoTargets
                    spacing: Skin.space.xs
                    Repeater {
                        model: picker.viewRepos
                        DeskButton {
                            required property string modelData
                            objectName: "workspace-create-repo-" + modelData
                            text: modelData
                            flatStyle: true
                            selected: picker.targetRepo === modelData
                            font.pixelSize: Skin.text.caption
                            enabled: !picker.busy
                            onClicked: picker.chooseCreateRepo(modelData)
                        }
                    }
                }
            }
            DeskButton {
                objectName: "workspace-create"
                Layout.fillWidth: true
                text: picker.labels.workspaceCreateTree
                symbol: "plus"
                alignLeft: true
                primary: true
                enabled: picker.canCreate
                description: picker.hasTask ? picker.labels.treeWorkdirTask
                    : picker.labels.workspaceCreateTree
                onClicked: picker.createTree()
            }
        }
    }
}
