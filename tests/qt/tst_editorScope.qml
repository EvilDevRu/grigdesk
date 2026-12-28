pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/modules/editor" as Editor

TestCase {
    id: test
    name: "EditorScope"

    readonly property var otherRepos: [{
        key: "web",
        trees: [{
            name: "site",
            path: "/demo/site",
            branch: "main"
        }]
    }]

    QtObject {
        id: reader
        property var pending: null
        signal received(var page)

        function fetch(request) {
            pending = request
        }

        function reset() {
            pending = null
        }
    }

    QtObject {
        id: workspace
        property bool workspaceFetching: false
        property string workspaceError: ""

        function refreshWorkspace() {
            workspaceFetching = true
        }
    }

    QtObject {
        id: editor
        readonly property var readers: ({editorScope: reader})
        readonly property var desk: ({catalog: workspace})
        readonly property var registry: ({busy: false})
        readonly property string project: "atlas"
        readonly property string repo: "mobile"
        readonly property string root: "/demo/mobile"
        property var projects: []
        property var repos: []
        property string failure: ""

        function defaultTree(items) {
            return items[0]
        }

        function updateTrees(items) {
            repos = items
        }
    }

    Editor.ScopeCatalog {
        id: catalog
        session: editor
        query: ""
    }

    /**
     * Между сценариями сбрасываем и запрос, и доступность проектов.
     * Пустой репозиторий имитирует проект без доступной папки.
     */
    function init() {
        failOnWarning(/.*/)
        catalog.browse("")
        workspace.workspaceFetching = false
        workspace.workspaceError = ""
        editor.projects = [{id: "atlas"}, {id: "north"}]
        editor.repos = [{
            key: "mobile",
            trees: []
        }]
        editor.failure = ""
    }

    /**
     * Возврат к открытому проекту отзывает запрос другого проекта.
     * Ответ после закрытия окна также не должен попадать в редактор.
     */
    function test_cancelPreview() {
        catalog.browse("north")
        compare(reader.pending.project, "north")
        verify(catalog.busy)
        catalog.browse("atlas")
        compare(reader.pending, null)
        verify(!catalog.busy)
        reader.received({data: test.otherRepos})
        compare(catalog.result.rows.length, 0)
        compare(editor.repos[0].key, "mobile")

        catalog.browse("north")
        catalog.browse("")
        reader.received({data: test.otherRepos})
        compare(catalog.preview.length, 0)
    }

    /**
     * Ошибка и повторная загрузка затрагивают только просматриваемый проект.
     * Общий каталог меняется лишь при обновлении открытого проекта.
     */
    function test_retry() {
        catalog.browse("north")
        reader.received({error: "offline"})
        compare(catalog.problem, "offline")
        compare(editor.failure, "")
        catalog.reload()
        verify(catalog.busy)
        compare(catalog.problem, "")
        reader.received({data: test.otherRepos})
        compare(catalog.result.rows[0].key, "web")
        verify(!catalog.result.rows[0].opened)
        compare(editor.repos[0].key, "mobile")

        catalog.browse("atlas")
        catalog.reload()
        reader.received({data: test.otherRepos})
        compare(editor.repos[0].key, "web")
    }

    /**
     * При пустом списке запрос уходит в каталог проектов. Пустой идентификатор
     * не должен попасть в запрос репозиториев и заменить открытые вкладки.
     */
    function test_missingProjects() {
        editor.projects = []
        workspace.workspaceError = "offline"
        compare(catalog.initialProject, "")
        compare(catalog.problem, "offline")
        catalog.reload()
        verify(workspace.workspaceFetching)
        verify(catalog.busy)
        compare(reader.pending, null)
        editor.projects = [{id: "north"}]
        compare(catalog.initialProject, "north")
    }
}
