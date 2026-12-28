pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/modules/chats" as Chats
import "../../client/ui/theme"

Item {
    id: screen

    width: 900
    height: 700

    property string chatId: "chat"
    property bool connected: true
    readonly property var session: state
    readonly property var selected: state.selected
    readonly property var catalog: directory
    readonly property var readers: ({
        chatTrees: reader,
        chatReturnTree: branchReader
    })
    readonly property var newTree: dialog
    readonly property var labels: new Proxy({
        workspaceCreateTree: "Создать ворктри…",
        workspaceCreateTarget: "Репозиторий для ворктри",
        workspaceFolderSearch: "Репозиторий, ветка или путь",
        workspaceGoTo: "Перейти",
        workspaceReturnToMain: "Вернуться в основную копию",
        workspaceReturn: "Вернуться",
        workspaceMainCopy: "Основная копия",
        workspaceFolder: "Папка",
        workspaceCatalogError: "Не удалось обновить каталог. Выбор не изменился.",
        treeUnavailable: "Не удалось проверить рабочую копию.",
        retry: "Повторить",
        projectDefaultRole: "По умолчанию",
        treeChatSingle: "Рабочей папкой станет только выбранная копия.",
        workspaceRepos: "Репозитории",
        worktrees: "Ворктри",
        project: "Проект",
        task: "Задача",
        cancel: "Отмена"
    }, {
        get: (values, key) => values[key] || String(key)
    })

    readonly property var copies: Array.from({length: 14}, (_, i) => ({
        repoKey: i < 10 ? "app" : "api",
        path: "/demo/worktrees/source-" + i + "/copy",
        branch: "feature/line-" + (i % 10)
    }))

    QtObject {
        id: state

        property var selected
        property int writes: 0
        property string writtenRepo: ""
        readonly property bool editable: true
        readonly property bool busy: false
        readonly property bool ready: true
        signal committed(string kind)
        signal failed(string reason, var saved)

        function perform(kind, request) {
            ++writes
            writtenRepo = request.options.workdir.repoKey
        }
    }

    QtObject {
        id: directory

        property var projects: [{
            id: "demo",
            title: "Demo",
            repos: ["app", "api"].concat(Array.from({length: 9}, (_, i) => "library-" + i))
                .map(key => ({key: key}))
        }]
        property var tasks: []
        property string workspaceError: ""
        property bool workspaceFetching: false

        function project(id) {
            return projects.find(entry => entry.id === id)
        }

        function primaryRepo(id) {
            return project(id)?.repos[0].key || ""
        }
    }

    QtObject {
        id: reader
        property int requests: 0
        signal received(var page)

        function fetch(request) {
            ++requests
        }

        function reset() {
            requests = 0
        }
    }

    QtObject {
        id: branchReader

        property var request: null
        signal received(var page)

        function fetch(query) {
            request = query
        }

        function reset() {
            request = null
        }
    }

    QtObject {
        id: dialog

        property bool visible: false
        property string repository: ""

        function show(project, repo) {
            repository = repo
        }
    }

    Item {
        id: trigger

        x: 80
        y: 12
        width: 96
        height: 36
        scale: Skin.zoom
        transformOrigin: Item.TopLeft
    }

    Chats.WorkspacePicker {
        id: picker
        desk: screen
    }

    TestCase {
        id: test
        name: "WorkspacePicker"
        when: windowShown

        readonly property var repos: findChild(picker.contentItem, "workspace-list")
        readonly property var trees: findChild(picker.contentItem, "workspace-trees")
        readonly property var search: findChild(picker.contentItem, "workspace-search")
        readonly property var back: findChild(picker.contentItem, "workspace-return")

        /**
         * Ответ Git тест выдаёт отдельно, в том числе после прокрутки или
         * нажатия кнопки. Каталог проекта доступен до этого ответа.
         */
        function init() {
            failOnWarning(/.*/)
            screen.Window.window.width = 900
            screen.Window.window.height = 700
            state.writes = 0
            state.writtenRepo = ""
            branchReader.request = null
            dialog.repository = ""
            state.selected = {
                revision: 1,
                workdir: {
                    kind: "project",
                    projectId: "demo",
                    repoKey: "app"
                }
            }
        }

        /**
         * Масштаб и плотность общие для всех окон. Восстанавливаем их,
         * чтобы следующий пример мог менять размеры независимо от предыдущего.
         */
        function cleanup() {
            picker.close()
            tryCompare(picker, "visible", false)
            directory.workspaceError = ""
            Skin.appearance = Skin.options.defaults
            Skin.zoom = 1
        }

        /**
         * Сразу после открытия фокус уже в поиске, а репозитории доступны
         * до завершения единственного запроса к Git для всего проекта.
         */
        function openFolders() {
            picker.show(null, "folder")
            tryCompare(search, "activeFocus", true)
            tryCompare(repos, "count", 11)
            compare(reader.requests, 1)
        }

        function selectTree(saved) {
            state.selected = {
                revision: 2,
                workdir: {
                    kind: "project",
                    projectId: "demo",
                    repoKey: saved.repoKey,
                    worktreePath: saved.path
                }
            }
        }

        /**
         * Возврат относится к репозиторию ворктри даже при поиске другого.
         * Git может считать основной не ту папку, которая зарегистрирована в проекте.
         */
        function test_returnToRepo() {
            selectTree(screen.copies[13])
            openFolders()
            verify(back.visible)
            compare(branchReader.request.project, "demo")
            compare(branchReader.request.repo, "api")
            compare(branchReader.request.kind, "worktrees")
            search.text = "library"
            tryCompare(repos, "count", 9)
            mouseClick(back)
            tryVerify(() => !!picker.pending)

            const title = findChild(picker.contentItem, "workspace-confirm-title")

            compare(title.text, "Основная копия · api")
            branchReader.received({data: {trees: [{
                main: true,
                branch: "wrong"
            }, {
                registered: true,
                branch: "release"
            }]}})
            compare(title.text, "Основная копия · api · release")
            compare(picker.pending.target.repoKey, "api")
            verify(!picker.pending.target.worktreePath)
            compare(state.writes, 0)
            verify(waitForPolish(screen.Window.window))
            mouseClick(findChild(picker.contentItem, "workspace-cancel"))
            tryVerify(() => back.visible)
            verify(back.text.includes("api · release"))
            compare(search.text, "library")
            compare(state.writes, 0)
        }

        /**
         * Обычная папка и привязанная задача не предлагают выход из ворктри.
         * Если «Код» отключён, остаётся переход в репозиторий без имени ветки.
         */
        function test_returnWithoutBranch() {
            openFolders()
            verify(!back.visible)
            compare(branchReader.request, null)
            picker.close()
            selectTree(screen.copies[1])
            openFolders()
            branchReader.received({error: "treeUnsupported"})
            verify(back.visible)
            compare(picker.returnDestination, "app")
            mouseClick(back)
            tryVerify(() => !!picker.pending)
            compare(findChild(picker.contentItem, "workspace-confirm").text, "Вернуться")
            verify(!picker.pending.target.repoKey)
            verify(!picker.pending.target.worktreePath)
            mouseClick(findChild(picker.contentItem, "workspace-cancel"))

            state.selected = Object.assign({}, state.selected, {taskId: "12"})
            tryVerify(() => !back.visible)
            compare(state.writes, 0)
        }

        /**
         * При переходе на другую вкладку поздний ответ не обновляет подпись.
         * В низком окне после ошибок остаются доступны кнопка и хотя бы одна строка.
         */
        function test_returnDuringErrors() {
            screen.Window.window.height = 340
            Skin.appearance = Object.assign({}, Skin.appearance, {density: 2})
            selectTree(screen.copies[11])
            openFolders()
            picker.setMode("project")
            verify(!back.visible)
            compare(branchReader.request, null)
            branchReader.received({data: {trees: [{
                registered: true,
                branch: "old"
            }]}})
            picker.setMode("folder")
            directory.workspaceError = "offline"
            reader.received({error: "treeUnavailable"})
            tryCompare(repos, "count", 12)
            verify(waitForPolish(screen.Window.window))
            verify(back.visible)
            compare(picker.returnDestination, "api")
            verify(repos.height >= Skin.sizes.workspaceRow)
            mouseClick(back)
            tryVerify(() => !!picker.pending)
            compare(picker.pending.target.repoKey, "api")
            compare(state.writes, 0)
        }

        /**
         * До ответа Git видна сохранённая копия. После ответа она последняя
         * из четырнадцати, при этом первая колонка остаётся в самом начале.
         */
        function test_delayedCurrent() {
            const saved = screen.copies[13]

            selectTree(saved)
            openFolders()
            tryCompare(trees, "count", 1)
            reader.received({data: screen.copies})
            tryCompare(trees, "count", 14)
            tryCompare(trees, "currentIndex", 13)
            tryVerify(() => trees.currentItem && trees.currentItem.rowCurrent)
            tryVerify(() => trees.currentItem.y + trees.currentItem.height <= trees.contentY + trees.height)
            compare(repos.contentY, repos.originY)
            compare(trees.currentItem.rowPath, saved.path)
            mouseClick(trees.currentItem)
            tryCompare(picker, "visible", false)
            compare(state.writes, 0)
        }

        /**
         * Ключ и путь участвуют в поиске даже при одинаковых названиях веток.
         * При отмене подтверждения текст запроса и выбранный чат сохраняются.
         */
        function test_searchAndCancel() {
            openFolders()
            reader.received({data: screen.copies})
            tryCompare(trees, "count", 14)

            const height = picker.height

            search.text = "line-3"
            tryCompare(trees, "count", 2)
            verify(!repos.visible)
            compare(picker.treeOwner, "")
            compare(picker.height, height)

            search.text = "source-13/"
            tryCompare(trees, "count", 1)
            compare(picker.treeOwner, "api")
            keyClick(Qt.Key_Return)
            tryVerify(() => !!picker.pending)

            const path = findChild(picker.contentItem, "workspace-confirm-path")

            compare(path.text, screen.copies[13].path)
            mouseClick(findChild(picker.contentItem, "workspace-cancel"))
            tryCompare(search, "activeFocus", true)
            compare(search.text, "source-13/")
            verify(!picker.pending)

            search.text = "missing"
            tryCompare(trees, "count", 0)
            tryCompare(repos, "count", 0)
            keyClick(Qt.Key_Return)
            verify(!picker.pending)
            compare(state.writes, 0)
            compare(reader.requests, 1)
        }

        /**
         * Меняем запрос и подтверждаем в том же цикле событий. У предыдущей
         * первой строки действие другое, она сразу меняла бы папку чата.
         */
        function test_immediateSearch() {
            openFolders()
            reader.received({data: screen.copies})
            search.text = "library"
            tryCompare(repos, "count", 9)

            search.text = "source-12/"
            search.accepted()
            verify(!!picker.pending)
            compare(picker.pending.target.worktreePath, screen.copies[12].path)
            compare(state.writes, 0)
        }

        /**
         * Ответ Git приходит между нажатием и отпусканием мыши.
         * До конца клика строка сохраняется, в чат уходит выбранный ключ.
         */
        function test_clickDuringLoad() {
            openFolders()
            verify(waitForPolish(screen.Window.window))

            const repo = findChild(picker.contentItem, "workspace-repo-api")

            mousePress(repo)
            verify(picker.held)
            reader.received({data: screen.copies})
            verify(waitForPolish(screen.Window.window))
            compare(trees.count, 0)
            mouseRelease(repo)
            tryCompare(trees, "count", 14)
            compare(state.writes, 1)
            compare(state.writtenRepo, "api")
        }

        /**
         * Координаты кнопки шапки и высота меню учитывают масштаб интерфейса.
         * Щелчок мимо открытого меню не должен выбирать репозиторий под ним.
         */
        function test_scaledAnchor() {
            screen.Window.window.width = 1440
            screen.Window.window.height = 1050
            Skin.zoom = 1.5
            picker.show(trigger, "folder")
            tryCompare(repos, "count", 11)
            verify(waitForPolish(screen.Window.window))

            const bottom = trigger.mapToItem(picker.overlay, 0, trigger.height)

            tryCompare(picker, "y", Math.round(bottom.y + picker.edge * picker.scale))
            compare(picker.x, bottom.x)

            const target = findChild(picker.contentItem, "workspace-create-target")

            mouseClick(target)
            tryCompare(target.popup, "visible", true)
            verify(waitForPolish(screen.Window.window))

            const view = target.popup.contentItem
            const corner = view.mapToItem(picker.overlay, view.width, view.height)
            const field = target.mapToItem(picker.overlay, 0, 0)
            const gap = (Skin.space.xs + target.popup.padding) * picker.scale

            verify(corner.x <= picker.overlay.width)
            verify(Math.abs(field.y - corner.y - gap) <= 1)
            compare(view.height % target.height, 0)
            mouseClick(findChild(picker.contentItem, "workspace-repo-api"))
            tryCompare(target.popup, "visible", false)
            verify(picker.visible)
            compare(target.value, "app")
            compare(state.writes, 0)
        }

        /**
         * При большом масштабе меню репозиториев повторяет масштаб окна.
         * Escape закрывает только меню и не меняет ни цель создания, ни чат.
         */
        function test_targetEscape() {
            Skin.zoom = 1.5
            openFolders()

            const target = findChild(picker.contentItem, "workspace-create-target")

            mouseClick(target)
            tryCompare(target.popup, "visible", true)
            compare(target.popup.scale, picker.scale)
            keyClick(Qt.Key_End)
            keyClick(Qt.Key_Escape)
            tryCompare(target.popup, "visible", false)
            verify(picker.visible)
            compare(target.value, "app")
            compare(state.writes, 0)
        }

        /**
         * Сохранённая копия остаётся доступна при ошибках обоих каталогов.
         * Подтверждение не перекрывает списки, отмена возвращает к ним.
         */
        function test_narrowNotices() {
            screen.Window.window.width = 320
            screen.Window.window.height = 520
            Skin.appearance = Object.assign({}, Skin.appearance, {density: 2})
            state.selected = {
                revision: 3,
                workdir: {
                    kind: "project",
                    projectId: "demo",
                    repoKey: "api",
                    worktreePath: screen.copies[11].path
                }
            }

            openFolders()
            directory.workspaceError = "offline"
            reader.received({error: "treeUnavailable"})
            tryCompare(trees, "count", 1)
            verify(waitForPolish(screen.Window.window))
            tryVerify(() => trees.visible && trees.height >= Skin.sizes.workspaceRow)
            tryVerify(() => repos.height >= Skin.sizes.workspaceRow)
            mouseClick(findChild(picker.contentItem, "workspace-repo-app"))
            tryVerify(() => !!picker.pending)
            verify(waitForPolish(screen.Window.window))
            verify(!repos.visible && !trees.visible)
            verify(findChild(picker.contentItem, "workspace-confirm").visible)
            mouseClick(findChild(picker.contentItem, "workspace-cancel"))
            tryVerify(() => repos.visible && trees.visible)

            directory.workspaceError = ""
            verify(waitForPolish(screen.Window.window))
            mouseClick(findChild(picker.contentItem, "workspace-trees-retry"))
            tryCompare(reader, "requests", 2)
            reader.received({data: screen.copies})
            tryCompare(trees, "count", 14)
            tryCompare(trees, "currentIndex", 11)
            compare(state.writes, 0)
        }

        /**
         * Один поиск управляет двумя списками. Проверяем переходы между ними
         * и открытие предложения по Enter без отправки команды в чат.
         */
        function test_keyboard() {
            openFolders()
            reader.received({data: screen.copies})
            tryCompare(trees, "count", 14)

            keyClick(Qt.Key_Down)
            tryCompare(repos, "activeFocus", true)
            compare(repos.currentIndex, 0)
            keyClick(Qt.Key_Right)
            tryCompare(trees, "activeFocus", true)
            keyClick(Qt.Key_Up)
            tryCompare(repos, "activeFocus", true)
            compare(repos.currentIndex, 10)
            keyClick(Qt.Key_Down)
            tryCompare(trees, "activeFocus", true)
            compare(trees.currentIndex, 0)
            keyClick(Qt.Key_Return)
            tryVerify(() => !!picker.pending)
            compare(picker.pending.target.worktreePath, screen.copies[0].path)
            compare(state.writes, 0)
        }

        /**
         * Выбор последнего репозитория не связан с текущей папкой чата.
         * В низком окне все строки и кнопка подтверждения остаются доступны.
         */
        function test_shortWindow() {
            screen.Window.window.width = 320
            screen.Window.window.height = 340
            openFolders()
            reader.received({data: screen.copies})
            tryCompare(repos, "count", 25)
            verify(!trees.visible)

            const target = findChild(picker.contentItem, "workspace-create-target")

            mouseClick(target)
            tryCompare(target.popup, "visible", true)
            keyClick(Qt.Key_End)
            keyClick(Qt.Key_Return)
            tryCompare(target, "value", "library-8")
            mouseClick(findChild(picker.contentItem, "workspace-create"))
            compare(dialog.repository, "library-8")
            compare(state.selected.workdir.repoKey, "app")

            mouseClick(search)
            search.text = "source-12/"
            tryCompare(repos, "count", 1)
            keyClick(Qt.Key_Return)
            tryVerify(() => !!picker.pending)
            verify(!repos.visible)

            const confirm = findChild(picker.contentItem, "workspace-confirm")

            tryVerify(() => confirm.visible && confirm.mapToItem(screen, 0, confirm.height).y <= 340)
            mouseClick(findChild(picker.contentItem, "workspace-cancel"))
            tryCompare(repos, "visible", true)
            compare(state.writes, 0)
        }
    }
}
