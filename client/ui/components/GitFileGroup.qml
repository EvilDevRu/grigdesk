import QtQuick

QtObject {
    id: section

    required property var files
    required property bool tree
    property string group: ""
    property string kind: group
    property string title: ""
    property bool heading: false
    property bool byRepo: false

    property var folded: new Set()
    readonly property var totals: heading ? countLines(files) : null
    readonly property var root: tree ? buildTree(files) : directory(files)
    readonly property var rows: visibleRows()

    // У конвейера несколько рабочих копий в одном снимке. Имя репозитория
    // входит и в ключ файла, и в пути папок, но сама запись остаётся исходной.
    function pathFor(file) {
        return byRepo && file.repo ? file.repo + "/" + file.path : file.path
    }

    /**
     * Считаем по полному снимку группы, чтобы сворачивание папок не меняло итог.
     * У одного пути в индексе и рабочей копии могут быть разные изменения.
     */
    function countLines(changes) {
        let added = 0
        let removed = 0

        for (const file of changes) {
            added += file.add || 0
            removed += file.del || 0
        }

        return {
            added,
            removed
        }
    }

    function directory(entries = []) {
        return {
            folders: new Map(),
            files: entries,
            count: 0
        }
    }

    /**
     * Строим дерево из снимка Git, включая уже удалённые с диска файлы.
     * Каждая папка считает все вложенные файлы независимо от раскрытия.
     */
    function buildTree(changes) {
        const top = directory()

        for (const file of changes) {
            const parts = pathFor(file).split("/").slice(0, -1)
            let parent = top

            for (const name of parts) {
                if (!parent.folders.has(name)) {
                    parent.folders.set(name, directory())
                }

                parent = parent.folders.get(name)
                parent.count++
            }

            parent.files.push(file)
        }

        return top
    }

    /**
     * В одном ListView сначала идут каталоги уровня, затем его файлы.
     * Сравнение и индекс получают исходную запись с полным путём и статусом.
     */
    function append(rows, parent, prefix, depth) {
        for (const name of Array.from(parent.folders.keys()).sort()) {
            const child = parent.folders.get(name)
            const path = prefix + name
            const open = !folded.has(path)

            rows.push({
                section,
                dir: true,
                path,
                name,
                depth,
                open,
                count: child.count
            })

            if (open) {
                append(rows, child, path + "/", depth + 1)
            }
        }

        for (const file of parent.files) {
            rows.push({
                section,
                group,
                file,
                depth
            })
        }
    }

    /**
     * Пустой путь отвечает за заголовок всей группы в редакторе.
     * У коммита и у конвейера своя шапка за пределами списка.
     */
    function visibleRows() {
        const result = []

        if (heading) {
            const open = !folded.has("")

            result.push({
                section,
                path: "",
                open,
                count: files.length
            })

            if (!open) {
                return result
            }
        }

        append(result, root, "", 0)

        return result
    }

    /**
     * У каждой группы свой набор путей. Новый набор обновляет привязку
     * видимых строк, не перестраивая дерево и не раскрывая дочерние папки.
     */
    function toggle(path) {
        const next = new Set(folded)

        if (!next.delete(path)) {
            next.add(path)
        }

        folded = next
    }

    /**
     * Закрываем каждый уровень сразу. При повторном раскрытии верхней
     * папки длинное дерево остаётся компактным.
     */
    function foldAll(collapse) {
        const next = new Set()

        if (collapse) {
            if (heading) {
                next.add("")
            }
            for (const file of files) {
                const parts = pathFor(file).split("/")

                parts.pop()
                while (parts.length) {
                    next.add(parts.join("/"))
                    parts.pop()
                }
            }
        }

        folded = next
    }
}
