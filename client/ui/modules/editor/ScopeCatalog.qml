import QtQuick
import "../../state"

QtObject {
    id: catalog

    required property var session
    required property string query

    property string project: ""
    property var preview: []
    property var collapsed: []
    property string failure: ""

    readonly property bool current: !!project && project === session.project
    readonly property var repos: current ? session.repos : preview
    readonly property var projects: session.projects
    readonly property string initialProject: projects.some(p => p.id === session.project)
        ? session.project : projects[0]?.id || ""
    readonly property var entry: projects.find(p => p.id === project)
    readonly property bool busy: channel.busy || (current && session.registry.busy)
        || (!entry && session.desk.catalog.workspaceFetching)
    readonly property string problem: failure || (!entry ? session.desk.catalog.workspaceError
        : current && !repos.length ? session.failure : "")
    readonly property var result: collect()
    readonly property Channel channel: Channel {
        reader: catalog.session.readers.editorScope
    }

    /**
     * Переключение проекта в окне меняет только предпросмотр. Свой канал
     * отменяет прошлое чтение и не прерывает загрузку файлов в редакторе.
     */
    function browse(id) {
        channel.reset()
        preview = []
        collapsed = []
        failure = ""
        project = id

        if (entry && !current) {
            reload()
        }
    }

    /**
     * Для открытого проекта обновляем также полку ворктри. Снимок другого
     * проекта попадёт в сессию только после выбора конкретного пути.
     */
    function reload() {
        if (!entry) {
            session.desk.catalog.refreshWorkspace()

            return
        }

        failure = ""
        channel.start({
            module: "editor",
            kind: "repos",
            project
        }, data => {
            if (current) {
                session.failure = ""
                session.updateTrees(data)
            } else {
                preview = data
            }
        }, reason => failure = reason)
    }

    function toggle(key) {
        collapsed = collapsed.includes(key) ? collapsed.filter(k => k !== key) : collapsed.concat(key)
    }

    function matches(key, tree, terms) {
        const text = [key, tree.name, tree.path, tree.branch].join(" ").toLowerCase()

        return terms.every(term => text.includes(term))
    }

    /**
     * Одна строка соответствует одной папке. Репозиторий представляет его
     * зарегистрированный путь, даже если Git первым вернул другую копию.
     * При поиске учитываем и свёрнутые группы, и полное имя репозитория.
     */
    function collect() {
        const rows = []
        const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
        let count = 0
        let total = 0

        for (const repo of repos) {
            const first = session.defaultTree(repo.trees)

            if (!first) {
                continue
            }

            const folded = collapsed.includes(repo.key)
            const trees = [first, ...repo.trees.filter(tree => tree.path !== first.path)]
            const visible = terms.length ? trees.filter(tree => matches(repo.key, tree, terms))
                : folded ? [first] : trees

            total += trees.length

            if (!visible.length) {
                continue
            }

            count++

            for (const tree of visible) {
                const primary = tree.path === first.path

                rows.push({
                    key: repo.key,
                    tree,
                    primary,
                    nested: !primary && visible[0].path === first.path,
                    copies: primary && !terms.length ? trees.length : 0,
                    expanded: !folded,
                    opened: current && repo.key === session.repo && tree.path === session.root
                })
            }
        }

        return {
            rows,
            count,
            total
        }
    }
}
