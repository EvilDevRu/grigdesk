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
 * У репозиториев и ворктри общий поиск. В чат записывается только конечное
 * назначение после выбора или подтверждения внизу окна.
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
    readonly property Item overlay: desk.Overlay.overlay
    readonly property real edge: Skin.space.md
    readonly property real roomWidth: overlay?.width ? overlay.width / scale : Skin.limits.minimum
    readonly property real roomHeight: overlay?.height ? overlay.height / scale : Skin.limits.minimumHeight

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
    readonly property bool showTaskPriority: hasTask && mode !== "task" && !pending
    readonly property bool folderMode: mode === "folder"
    readonly property string returnRepo: {
        if (!visible || !folderMode || hasTask || !currentWorkdir.worktreePath
                || !currentProject || viewProject !== currentProject) {
            return ""
        }

        const key = workspaceModel.effectiveRepo(currentWorkdir, catalog.primaryRepo(currentProject))

        return viewRepos.includes(key) ? key : ""
    }
    readonly property string returnDestination: returnBranch ? returnRepo + " · " + returnBranch : returnRepo
    readonly property bool confirmingReturn: !!returnRepo && pending?.key === "repo:" + returnRepo
    readonly property bool split: folderMode && multipleRepos && roomWidth >= Skin.limits.phone
    readonly property bool shortWindow: roomHeight < Skin.limits.shortSheet
    // В самом низком окне кнопка возврата и ошибки делят место над списками.
    // Если заголовки вытеснят строки, объединяем группы и даём прокрутить ошибки.
    readonly property bool combined: folderMode && shortWindow
        && (!split || (!!returnRepo && roomHeight - messageHeight < Skin.limits.minimumHeight))
    readonly property real messageHeight: {
        const room = roomHeight * 0.2
        const limit = returnRepo && roomHeight < Skin.limits.sheet
            ? Math.max(Skin.sizes.button, room - Skin.sizes.button - Skin.space.md) : room

        return Math.min(notices.implicitHeight, limit)
    }

    // В узком окне для двух групп нужна дополнительная строка заголовка.
    // При нехватке места подтверждение временно заменяет поиск и списки.
    readonly property bool reviewOnly: !!pending && roomHeight - messageHeight
        < (folderMode && !split ? Skin.limits.sheet : Skin.limits.shortSheet)
    readonly property bool showCreate: folderMode && !pending && !busy && !hasTask && !!viewRepos.length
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
    property string returnBranch: ""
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
    property bool resetRequested: false
    property bool revealRequested: false

    readonly property var groups: folderMode ? buildFolderRows() : ({
        main: mode === "project" ? buildProjectRows() : buildTaskRows(),
        trees: []
    })
    readonly property string treeOwner: {
        const key = groups.trees[0]?.rowRepoKey

        return multipleRepos && key && groups.trees.every(row => row.rowRepoKey === key) ? key : ""
    }
    readonly property int rowCount: groups.main.length + groups.trees.length
    readonly property bool listBusy: catalog.workspaceFetching || (folderMode && treesLoading)
    readonly property bool moving: primaryList.moving || treeList.moving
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
    Channel {
        id: returnTree
        reader: picker.desk.readers.chatReturnTree
    }

    parent: overlay
    modal: false
    dim: false
    focus: true
    scale: Skin.zoom
    transformOrigin: Popup.TopLeft
    padding: Skin.space.md
    width: Math.min(split ? Skin.sizes.workspaceFoldersWidth : Skin.sizes.workspacePickerWidth,
        roomWidth - edge * 2)
    height: {
        const limit = roomHeight - edge * 2
        const ideal = contents.implicitHeight + padding * 2

        if (ideal <= limit || reviewOnly) {
            return Math.min(ideal, limit)
        }

        // На низком экране не оставляем полстроки у края панели действий.
        const space = limit - ideal + results.implicitHeight - results.headings

        return space >= results.itemHeight ? limit - space % results.itemHeight : limit
    }
    closePolicy: (busy || desk.newTree?.visible || createTarget.popup.visible) ? Popup.CloseOnEscape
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
        viewProject = currentProject || folderTabProject

        if (folderMode && !viewRepos.length) {
            viewProject = folderTabProject
        }

        targetRepo = ""
        ensureProjectState()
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
        targetRepo = ""
        ensureProjectState()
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
        activateRows(false)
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

    /**
     * Вписываем окно в доступную область с учётом масштаба. В узком окне
     * ширина меняется сразу при переходе между вкладками и повороте экрана.
     */
    function position() {
        if (!visible || !overlay) {
            return
        }

        let left = (roomWidth - width) / 2
        let top = (roomHeight - height) / 2

        if (owner && owner.visible && !Skin.touch) {
            const below = owner.mapToItem(overlay, 0, owner.height)

            left = below.x / scale
            top = below.y / scale + edge

            if (top + height > roomHeight - edge) {
                const above = owner.mapToItem(overlay, 0, 0).y / scale - height - edge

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
                const start = picker.folderMode && picker.currentWorkdir.worktreePath
                    && treeList.count ? treeList : primaryList

                start.view.forceActiveFocus()
            }
        })
    }

    /**
     * Устойчивое имя строки для оконных проверок строится по данным папки,
     * ветки или задачи, а не по текущему индексу видимого списка.
     */
    function objectNameFor(type, id, repoKey, path) {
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

        return {
            main: combined ? repoRows.concat(treeRows) : repoRows,
            trees: combined ? [] : treeRows
        }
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

        if (held || moving || reconcileQueued) {
            return
        }

        reconcileQueued = true
        Qt.callLater(() => {
            reconcileQueued = false

            if (picker.rowsDirty && !picker.held && !picker.moving) {
                picker.reconcileNow()
            }
        })
    }

    /**
     * После отпускания указателя применяем отложенное обновление списка,
     * если ответ каталога пришёл во время взаимодействия.
     */
    function resumeReconcile() {
        if (rowsDirty && !held && !moving) {
            scheduleReconcile()
        }
    }

    /**
     * Обе группы переключаются вместе. При обновлении Git каждый список
     * сохраняет свою позицию, а при смене режима показывает текущую папку.
     */
    function reconcileNow() {
        rowsDirty = false
        primaryList.reconcile(resetRequested, revealRequested)
        treeList.reconcile(resetRequested, revealRequested)
        resetRequested = false
        revealRequested = false
    }

    function activateRows(reveal) {
        resetRequested = true
        revealRequested = reveal
        scheduleReconcile()
    }

    /**
     * На краю списка продолжаем навигацию в другой группе. Пустая группа
     * и недоступные при привязанной задаче ворктри не перехватывают фокус.
     */
    function moveSelection(source, delta) {
        if (source && source.focusIndex(source.nextIndex(source.view.currentIndex, delta))) {
            return
        }

        const primaryFirst = source ? source === treeList : delta > 0
        const order = primaryFirst ? [primaryList, treeList] : [treeList, primaryList]

        for (const section of order) {
            const start = delta > 0 ? -1 : section.count

            if (section.focusIndex(section.nextIndex(start, delta))) {
                return
            }
        }
    }

    /**
     * Стрелки влево и вправо возвращают фокус к последней строке колонки.
     * При вертикальном расположении групп навигация идёт вверх и вниз.
     */
    function focusColumn(delta) {
        if (split) {
            const section = delta > 0 ? treeList : primaryList

            section.focusIndex(section.view.currentIndex)
        }
    }

    /**
     * Enter может прийти до отложенной отрисовки фильтра. В этом случае
     * сначала обновляем обе группы, иначе сработает строка прошлого запроса.
     */
    function activateFirst() {
        if (held || moving) {
            return
        }

        if (rowsDirty) {
            reconcileNow()
        }

        const first = primaryList.nextIndex(-1, 1)

        if (first >= 0) {
            primaryList.choose(first)
        } else {
            treeList.choose(treeList.nextIndex(-1, 1))
        }
    }

    /**
     * Клик или Enter по строке либо закрывает окно для текущего значения,
     * либо строит конечное назначение и передаёт его правилу подтверждения.
     */
    function activateRow(row) {
        if (!interactive || !row || !row.rowEnabled || row.rowType === "empty") {
            return
        }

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
            chooseRepo(row.rowId)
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
     * Строка репозитория и быстрый возврат выбирают одну и ту же папку.
     * Для основного репозитория сохраняем следование настройке проекта.
     */
    function chooseRepo(key) {
        const explicit = key !== catalog.primaryRepo(viewProject)
        const target = workspaceModel.destinationRepo(viewProject, key, explicit)

        selectWorkdir(target, {rowKey: "repo:" + key})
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
        const key = row?.rowKey || ""

        if (!hasTask && !pathReplacement && !fromTree && !toTree) {
            pending = null
            startWrite(target, "", key)
            return
        }

        const destination = workspaceModel.destinationLabel(target, catalog, labels)
        const project = workspaceModel.projectId(target)
        const multiple = (catalog.project(project)?.repos?.length || 0) > 1
        const notes = []
        let title = toTree ? workspaceModel.folderLabel(target, catalog, row?.rowBranch, labels)
            : destination

        if (hasTask) {
            notes.push(labels.workspaceTaskPriority)
            title = labels.workspaceTaskAfterUnlink.replace("{folder}", () => destination)
        }
        if (pathReplacement) {
            notes.push(labels.workspacePathReplacement.replace("{folder}", () => destination))
        }
        if (multiple && (fromTree || toTree)) {
            notes.push(toTree ? labels.treeChatSingle : labels.treeChatProject)
        }

        const action = hasTask ? labels.workspaceApplyAfterUnlink : labels.workspaceGoTo

        propose(target, taskId, key, title, notes, action)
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
        if (hasTask || !interactive) {
            return
        }

        const destination = workspaceModel.destinationTree(projectId, tree.repoKey, tree.path)

        selectWorkdir(destination, {
            rowKey: "tree:" + tree.repoKey + ":" + tree.path,
            rowBranch: tree.branch || tree.name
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

    // В каталоге чата есть только дополнительные ворктри. Ветку берём
    // у зарегистрированной папки, даже если Git считает основной другую.
    // При недоступном плагине «Код» возврат работает по ключу репозитория.
    onReturnRepoChanged: {
        returnBranch = ""

        if (returnTree.busy) {
            returnTree.reset()
        }

        if (returnRepo) {
            returnTree.start({
                module: "editor",
                kind: "worktrees",
                project: currentProject,
                repo: returnRepo
            }, data => {
                const registered = data.trees.find(tree => tree.registered)

                picker.returnBranch = registered?.branch || ""
            }, null)
        }
    }

    onOpened: {
        position()
        reconcileNow()
        focusInitial()
    }
    onHeldChanged: resumeReconcile()
    onGroupsChanged: scheduleReconcile()
    onCombinedChanged: activateRows(true)
    // При смене масштаба размеры окна и его содержимого обновляются по очереди.
    // Привязываем меню к кнопке по итоговым размерам за один проход.
    onHeightChanged: Qt.callLater(position)
    onWidthChanged: Qt.callLater(position)
    onRoomWidthChanged: Qt.callLater(position)
    onRoomHeightChanged: Qt.callLater(position)
    onSearchVisibleChanged: {
        if (!searchVisible && projectQuery) {
            projectQuery = ""
            syncSearch()
            scheduleReconcile()
        }
    }
    onClosed: {
        const trigger = owner

        createTarget.popup.close()
        channel.reset()
        ++treesGeneration
        ++createGeneration
        clearState()

        if (trigger && trigger.visible) {
            trigger.forceActiveFocus()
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
        readonly property int pickerRowCount: picker.rowCount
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
            Layout.leftMargin: Skin.space.hairline
            spacing: Skin.space.xs

            Repeater {
                model: ["project", "folder", "task"]

                DeskButton {
                    required property string modelData
                    objectName: "workspace-mode-" + modelData
                    text: modelData === "folder" ? picker.labels.workspaceFolder : picker.labels[modelData]
                    tabStyle: true
                    flatStyle: true
                    selected: picker.mode === modelData
                    font.pixelSize: Skin.text.label
                    enabled: !picker.busy && (modelData !== "folder" || !!picker.folderTabProject)
                    onClicked: picker.setMode(modelData)
                }
            }
            Item {
                Layout.fillWidth: true
            }
            DeskButton {
                objectName: "workspace-close"
                description: picker.labels.close
                symbol: "close"
                flatStyle: true
                onClicked: picker.close()
            }
        }

        Separator {
            Layout.fillWidth: true
            Layout.topMargin: -contents.spacing
            Layout.leftMargin: -picker.padding + Skin.sizes.border
            Layout.rightMargin: Layout.leftMargin
            Layout.bottomMargin: Skin.space.md
        }

        GridLayout {
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.md
            Layout.rightMargin: Skin.space.md
            Layout.bottomMargin: Skin.space.xs
            visible: !picker.reviewOnly && (picker.folderMode || picker.searchVisible)
            columns: picker.split || picker.shortWindow ? 2 : 1
            columnSpacing: Skin.space.xl
            rowSpacing: Skin.space.md

            RowLayout {
                visible: picker.folderMode
                Layout.fillWidth: !picker.split && !picker.shortWindow
                Layout.minimumWidth: 0
                Layout.preferredWidth: picker.split ? results.repoWidth
                    : picker.shortWindow ? Math.round(results.width * 0.36) : -1
                spacing: Skin.space.md

                DeskButton {
                    objectName: "workspace-back-projects"
                    visible: picker.folderFromProject
                    description: picker.labels.projectBack
                    symbol: "back"
                    flatStyle: true
                    enabled: !picker.busy
                    onClicked: picker.returnToProjects()
                }
                Avatar {
                    visible: !picker.combined || !picker.folderFromProject
                    project: picker.viewProject
                    title: projectTitle.text
                    icon: picker.catalog.project(picker.viewProject)?.icon || ""
                    size: Skin.sizes.avatarSmall
                }
                Caption {
                    id: projectTitle
                    objectName: "workspace-project-title"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: picker.catalog.project(picker.viewProject)?.title || picker.viewProject
                    font.weight: Skin.text.strong
                    font.pixelSize: Skin.text.label
                    ToolTip.visible: truncated && projectHover.hovered
                    ToolTip.text: Format.tooltip(text)
                    ToolTip.delay: Skin.motion.hint
                    HoverHandler {
                        id: projectHover
                    }
                }
            }

            Search {
                id: search
                objectName: "workspace-search"
                visible: picker.searchVisible
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                implicitWidth: Skin.sizes.choiceWidth
                fullHint: picker.searchPlaceholder
                shortHint: picker.labels.searchRows
                clearLabel: picker.labels.clear
                clearOnEscape: false
                busy: picker.listBusy
                font.pixelSize: Skin.text.label
                enabled: !picker.busy
                onTextChanged: {
                    if (!picker.searchGuard && !picker.busy) {
                        picker.selectQuery(text)
                    }
                }
                onAccepted: picker.activateFirst()
                onCleared: picker.focusInitial()
                Keys.onDownPressed: picker.moveSelection(null, 1)
                Keys.onUpPressed: picker.moveSelection(null, -1)
            }
        }

        AbstractButton {
            id: returnButton
            objectName: "workspace-return"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.leftMargin: Skin.space.md
            Layout.rightMargin: Skin.space.md
            Layout.bottomMargin: Skin.space.xs
            implicitHeight: Skin.sizes.button
            horizontalPadding: Skin.space.lg
            visible: !!picker.returnRepo && !picker.pending && !picker.busy
            enabled: picker.interactive
            hoverEnabled: true
            text: picker.labels.workspaceReturnToMain + " · " + picker.returnDestination
            Accessible.name: text
            ToolTip.visible: hovered && (returnFolder.truncated || width < Skin.limits.form)
            ToolTip.text: Format.tooltip(text)
            ToolTip.delay: Skin.motion.hint
            onClicked: picker.chooseRepo(picker.returnRepo)

            background: ActionSurface {
                control: returnButton
                idle: Skin.colors.active
            }
            contentItem: RowLayout {
                spacing: Skin.space.md

                Glyph {
                    name: "back"
                    ink: Skin.colors.accent
                    size: Skin.sizes.iconSmall
                }
                Caption {
                    text: returnButton.width < Skin.limits.form
                        ? picker.labels.workspaceReturn : picker.labels.workspaceReturnToMain
                    color: Skin.colors.accent
                    font.weight: Skin.text.strong
                }
                Caption {
                    id: returnFolder
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    horizontalAlignment: Text.AlignRight
                    text: picker.returnDestination
                    color: Skin.colors.ink
                    elide: Text.ElideMiddle
                }
            }
        }

        // Ошибки двух каталогов могут прийти одновременно. На низком экране
        // оставляем место для самих репозиториев и прокручиваем сообщения.
        Flickable {
            id: messages
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.md
            Layout.rightMargin: Skin.space.md
            Layout.preferredHeight: picker.messageHeight
            Layout.minimumHeight: Layout.preferredHeight
            visible: !picker.reviewOnly && notices.implicitHeight > 0
            contentHeight: notices.implicitHeight
            contentWidth: width
            clip: true
            interactive: contentHeight > height
            boundsBehavior: Flickable.StopAtBounds
            ScrollBar.vertical: ScrollBar {
                policy: size < 1 ? ScrollBar.AlwaysOn : ScrollBar.AlwaysOff
            }

            component Message: RowLayout {
                property alias text: caption.text
                property bool warning: false
                property string retryName: ""
                signal retry()

                visible: !!text
                Layout.fillWidth: true
                spacing: Skin.space.sm

                Caption {
                    id: caption
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    color: parent.warning ? Skin.colors.warn : Skin.colors.muted
                    wrapMode: Text.Wrap
                    elide: Text.ElideNone
                    font.pixelSize: Skin.text.caption
                    lineHeight: Skin.text.reading
                }
                DeskButton {
                    objectName: parent.retryName
                    visible: !!objectName
                    text: picker.labels.retry
                    flatStyle: true
                    enabled: !picker.busy
                    onClicked: parent.retry()
                }
            }

            ColumnLayout {
                id: notices
                width: Math.max(0, messages.width - Skin.space.md)
                spacing: Skin.space.xs

                Message {
                    objectName: "workspace-error"
                    text: picker.checking ? "" : picker.failure
                    warning: true
                    onTextChanged: messages.contentY = 0
                }
                Message {
                    objectName: "workspace-checking"
                    text: picker.checking ? picker.labels.workspaceChecking : ""
                }
                Message {
                    objectName: "workspace-blocked"
                    text: picker.busy ? "" : picker.blockedHint
                    warning: true
                }
                Message {
                    objectName: "workspace-catalog-error"
                    text: picker.catalogError ? picker.labels.workspaceCatalogError : ""
                    warning: true
                    retryName: "workspace-catalog-retry"
                    onRetry: picker.catalog.refreshWorkspace()
                }
                Message {
                    objectName: "workspace-trees-error"
                    text: picker.treeError ? picker.treeRetryText : ""
                    warning: true
                    retryName: "workspace-trees-retry"
                    onRetry: picker.retryTrees()
                }
                Message {
                    objectName: "workspace-tree-missing"
                    text: picker.currentTreeMissing ? picker.labels.treeNotFound : ""
                    warning: true
                }
                Message {
                    objectName: "workspace-loading"
                    text: !picker.searchVisible && picker.catalog.workspaceFetching
                        ? picker.labels.loading : ""
                }
                Message {
                    objectName: "workspace-task-priority"
                    text: picker.showTaskPriority ? picker.labels.workspaceTaskPriority : ""
                }
            }
        }

        Item {
            id: results

            readonly property int repoWidth: Math.min(Skin.sizes.workspaceRepoWidth,
                Math.round(width * 0.41))
            readonly property int gap: Skin.space.xl
            readonly property bool both: primaryList.visible && treeList.visible
            readonly property int itemHeight: picker.mode === "project"
                ? Skin.sizes.workspaceProjectRow : Skin.sizes.workspaceRow

            // Список сохраняет высоту при поиске. В узком окне короткая группа
            // отдаёт остаток второй, чтобы обе можно было листать с первого экрана.
            readonly property int mainRows: picker.folderMode
                ? picker.viewRepos.length + (picker.combined ? picker.trees.length : 0)
                : picker.mode === "project" ? (picker.catalog.projects || []).length + 1
                : (picker.catalog.tasks || []).length + (picker.hasTask ? 1 : 0)
            readonly property int repoRows: Math.max(mainRows, picker.groups.main.length)
            readonly property int treeRows: picker.folderMode && !picker.combined
                ? Math.max(picker.trees.length, picker.groups.trees.length) : 0
            readonly property int header: picker.folderMode && !picker.combined
                ? Skin.sizes.workspaceHeader : 0
            readonly property int headings: !picker.split && treeRows ? 2 * header + gap : header
            readonly property int totalRows: picker.split ? Math.max(repoRows, treeRows) : repoRows + treeRows
            readonly property int maxRows: Math.floor(Skin.sizes.workspaceList / itemHeight)
            readonly property int slots: Math.max(0, Math.floor((height - headings) / itemHeight))
            readonly property int upperRows: Math.min(primaryList.count,
                Math.max(Math.floor(slots / 2), slots - treeList.count))

            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 0
            visible: !picker.reviewOnly
            implicitHeight: Math.max(Skin.sizes.workspaceEmpty,
                headings + Math.min(totalRows, maxRows) * itemHeight)

            WorkspaceList {
                id: primaryList
                listName: "workspace-list"
                picker: picker
                rowHeight: results.itemHeight
                title: results.header && count ? picker.labels.workspaceRepos : ""
                entries: picker.groups.main
                visible: !treeList.visible || count > 0
                width: results.both && picker.split ? results.repoWidth : results.width
                height: results.both && !picker.split
                    ? results.header + results.upperRows * rowHeight : results.height
                loading: picker.listBusy
                emptyText: picker.listEmptyText
            }

            Separator {
                visible: results.both
                vertical: picker.split
                x: vertical ? primaryList.width + results.gap / 2 : 0
                y: vertical ? Skin.space.md : primaryList.height + results.gap / 2
                width: vertical ? Skin.sizes.border : results.width
                height: vertical ? Math.max(0, results.height - Skin.space.md) : Skin.sizes.border
            }

            WorkspaceList {
                id: treeList
                listName: "workspace-trees"
                picker: picker
                rowHeight: results.itemHeight
                ownerLabel: picker.treeOwner
                title: picker.labels.worktrees
                entries: picker.groups.trees
                visible: picker.folderMode && !picker.combined && (count > 0
                    || (picker.split && !picker.folderQuery.trim() && !picker.treeError))
                x: picker.split && results.both ? primaryList.width + results.gap : 0
                y: !picker.split && results.both ? primaryList.height + results.gap : 0
                width: Math.max(0, results.width - x)
                height: Math.max(0, results.height - y)
                loading: picker.treesLoading
                busyText: picker.labels.workspaceTreesLoading
                emptyText: picker.labels.workspaceNoTrees
            }
        }

        Separator {
            Layout.fillWidth: true
            Layout.topMargin: Skin.space.xs
            Layout.bottomMargin: Skin.space.md
            Layout.leftMargin: -picker.padding + Skin.sizes.border
            Layout.rightMargin: Layout.leftMargin
            visible: !picker.reviewOnly && (!!picker.pending || picker.showCreate)
        }

        ColumnLayout {
            objectName: "workspace-confirm-panel"
            visible: !!picker.pending
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.md
            Layout.rightMargin: Skin.space.md
            Layout.bottomMargin: Skin.space.md
            spacing: Skin.space.md

            Flickable {
                id: details
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Layout.preferredHeight: Math.min(summary.implicitHeight,
                    picker.roomHeight * (picker.reviewOnly ? 0.5 : 0.28))
                Layout.minimumHeight: Layout.preferredHeight
                clip: true
                contentWidth: width
                contentHeight: summary.implicitHeight
                interactive: contentHeight > height
                boundsBehavior: Flickable.StopAtBounds
                ScrollBar.vertical: ScrollBar {
                    policy: size < 1 ? ScrollBar.AlwaysOn : ScrollBar.AlwaysOff
                }

                ColumnLayout {
                    id: summary
                    width: Math.max(0, details.width - Skin.space.md)
                    spacing: Skin.space.xs

                    Caption {
                        objectName: "workspace-confirm-title"
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        text: picker.confirmingReturn
                            ? picker.labels.workspaceMainCopy + " · " + picker.returnDestination
                            : picker.pending?.title || ""
                        font.weight: Skin.text.strong
                        font.pixelSize: Skin.text.label
                        wrapMode: Text.Wrap
                        elide: Text.ElideNone
                        onTextChanged: details.contentY = 0
                    }
                    Caption {
                        objectName: "workspace-confirm-path"
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        visible: !!text
                        text: picker.pending?.mode === "folder"
                            ? picker.pending.target.worktreePath || "" : ""
                        font.pixelSize: Skin.text.caption
                        color: Skin.colors.soft
                        wrapMode: Text.Wrap
                        elide: Text.ElideNone
                    }
                    Repeater {
                        model: picker.pending?.notes || []
                        Caption {
                            required property string modelData
                            Layout.fillWidth: true
                            Layout.minimumWidth: 0
                            text: modelData
                            color: Skin.colors.muted
                            font.pixelSize: Skin.text.caption
                            wrapMode: Text.Wrap
                            elide: Text.ElideNone
                        }
                    }
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Skin.space.md

                Item {
                    Layout.fillWidth: true
                }
                DeskButton {
                    objectName: "workspace-cancel"
                    text: picker.labels.cancel
                    flatStyle: true
                    onClicked: {
                        picker.pending = null
                        picker.focusInitial()
                    }
                }
                DeskButton {
                    id: confirmButton
                    objectName: "workspace-confirm"
                    Layout.minimumWidth: 0
                    primary: true
                    text: picker.confirmingReturn ? picker.labels.workspaceReturn
                        : picker.pending?.actionLabel || ""
                    enabled: picker.interactive
                    onClicked: picker.confirmPending()
                }
            }
        }

        RowLayout {
            objectName: "workspace-create-panel"
            visible: picker.showCreate
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.md
            Layout.rightMargin: Skin.space.md
            Layout.bottomMargin: Skin.space.md
            spacing: Skin.space.md

            Caption {
                visible: createTarget.visible && picker.split
                text: picker.labels.workspaceCreateTarget
                color: Skin.colors.soft
            }
            Choice {
                id: createTarget
                objectName: "workspace-create-target"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                visible: picker.multipleRepos
                label: picker.labels.workspaceCreateTarget
                value: picker.targetRepo
                items: picker.viewRepos.map(key => ({
                    id: key,
                    label: key
                }))
                // Поле находится внизу. Открываем список вверх в координатах
                // поля, чтобы Qt при развороте меню не применял масштаб дважды.
                popup.y: -createTarget.popup.height - Skin.space.xs
                popup.width: Math.max(createTarget.width, Skin.sizes.choiceWidth)
                popup.height: {
                    const inset = createTarget.popup.padding * 2
                    const limit = Math.floor((Skin.sizes.choicePopupMaxHeight - inset) / createTarget.height)

                    return Math.min(createTarget.count, limit) * createTarget.height + inset
                }
                popup.scale: picker.scale
                popup.transformOrigin: Popup.TopLeft
                popup.modal: true
                popup.dim: false
                popup.closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutside
                enabled: picker.interactive
                ToolTip.visible: hovered && !popup.visible
                ToolTip.text: Format.tooltip(label + " · " + value)
                ToolTip.delay: Skin.motion.hint
                onPicked: key => picker.chooseCreateRepo(key)
            }
            Item {
                visible: !createTarget.visible
                Layout.fillWidth: true
            }
            DeskButton {
                objectName: "workspace-create"
                text: picker.labels.workspaceCreateTree
                symbol: "plus"
                ink: Skin.colors.accent
                enabled: picker.canCreate
                description: picker.hasTask ? picker.labels.treeWorkdirTask
                    : picker.labels.workspaceCreateTree + " · " + picker.targetRepo
                onClicked: picker.createTree()
            }
        }
    }
}
