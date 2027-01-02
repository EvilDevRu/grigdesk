import QtQuick
import "../../components"

QtObject {
    id: selection

    required property var git
    required property bool tree
    readonly property var labels: git.labels

    property string query: ""
    property var current: null
    property string anchor: ""
    property var marked: new Set()
    property var savedFolders: null
    readonly property int count: marked.size
    readonly property string term: query.trim().toLowerCase()
    readonly property var groups: [staged, working, untracked, conflicts]
    readonly property var rows: visibleRows()
    readonly property var work: filter(git.work)
    readonly property var chosen: count ? scope(current, current.files.filter(f => marked.has(f.path))) : null
    readonly property var folderCounts: count && tree ? countSelected(marked) : new Map()

    readonly property GitFileGroup staged: GitFileGroup {
        group: "staged"
        heading: true
        title: selection.labels.editorStaged
        tree: selection.tree
        files: selection.filter(selection.git.staged)
    }
    readonly property GitFileGroup working: GitFileGroup {
        group: "work"
        heading: true
        title: selection.labels.editorWork
        tree: selection.tree
        files: selection.work.filter(f => !selection.isNew(f) && f.status !== "U")
    }
    readonly property GitFileGroup untracked: GitFileGroup {
        group: "work"
        kind: "untracked"
        heading: true
        title: selection.labels.editorUntracked
        tree: selection.tree
        files: selection.work.filter(selection.isNew)
    }
    readonly property GitFileGroup conflicts: GitFileGroup {
        group: "work"
        kind: "conflicts"
        heading: true
        title: selection.labels.editorConflicts
        tree: selection.tree
        files: selection.work.filter(f => f.status === "U")
    }

    function isNew(file) {
        return file.status === "A" && file.untracked !== false
    }

    function filter(files) {
        return term ? files.filter(f => f.path.toLowerCase().includes(term)
            || f.oldPath?.toLowerCase().includes(term)) : files
    }

    /**
     * Два основных заголовка остаются видны при переносе последнего изменения.
     * Пустые результаты фильтра и дополнительные группы не занимают строку.
     */
    function visibleRows() {
        if (!git.count) {
            return []
        }

        let result = []
        for (const section of groups) {
            if (section.files.length || (!term && (section === staged || section === working))) {
                result = result.concat(section.rows)
            }
        }

        return result
    }

    function foldAll(collapse) {
        for (const section of groups) {
            section.foldAll(collapse)
        }
    }

    /**
     * Поиск раскрывает совпадения. Возвращаем ручные сворачивания, когда
     * фильтр снят, и не переносим выделенные пути в другой набор.
     */
    onTermChanged: {
        clear()
        if (term) {
            if (!savedFolders) {
                savedFolders = groups.map(section => section.folded)
            }
            foldAll(false)
        } else if (savedFolders) {
            groups.forEach((section, index) => section.folded = savedFolders[index])
            savedFolders = null
        }
    }

    function clear() {
        marked = new Set()
        current = null
        anchor = ""
    }

    function reset() {
        query = ""
        clear()
        foldAll(false)
    }

    /**
     * Одна команда всегда относится к одной секции. Внутренние имена work
     * и staged остаются прежними для сравнения и частичного индекса.
     */
    function scope(section, files, row = null) {
        return {
            section: section.kind,
            group: section.group,
            title: section.title,
            discardable: section.kind === "work" && files.every(f => f.status !== "A"),
            files,
            paths: files.map(f => f.path),
            directory: row?.dir && !term ? row.path : "",
            path: row?.file?.path || row?.path || "",
            file: row?.file || null,
            row
        }
    }

    function key(row) {
        return row.file ? "file/" + row.file.path : "dir/" + row.path
    }

    /**
     * Папка охватывает все совпавшие дочерние файлы, включая свёрнутые.
     * Граница по слешу не позволяет src захватить src-other.
     */
    function entries(row) {
        if (row.file) {
            return [row.file]
        }
        if (!row.dir) {
            return row.section.files
        }
        return row.section.files.filter(f => f.path.startsWith(row.path + "/"))
    }

    function target(row) {
        return scope(row.section, entries(row), row)
    }

    /**
     * По одному проходу выбранных путей получаем счётчики для всех предков.
     * Свёрнутая папка тоже показывает, какая часть файлов выделена.
     */
    function countSelected(paths) {
        const counts = new Map()
        for (const path of paths) {
            for (let pos = path.indexOf("/"); pos >= 0; pos = path.indexOf("/", pos + 1)) {
                const parent = path.slice(0, pos)
                counts.set(parent, (counts.get(parent) || 0) + 1)
            }
        }

        return counts
    }

    /**
     * Выбор ограничен одной секцией. Файлы с тем же путём в соседних
     * секциях и их каталоги не получают подсветку.
     */
    function selectedCount(row) {
        if (current !== row.section || !count) {
            return 0
        }
        if (row.file) {
            return marked.has(row.file.path) ? 1 : 0
        }
        return row.dir ? folderCounts.get(row.path) || 0 : count
    }

    function selected(row) {
        const n = selectedCount(row)
        return n > 0 && n === (row.file ? 1 : row.count)
    }

    function all(section = current) {
        const owner = section?.files.length ? section : groups.find(group => group.files.length)
        if (owner) {
            current = owner
            marked = new Set(owner.files.map(f => f.path))
            anchor = ""
        }
    }

    /**
     * Диапазон следует порядку на экране. Если он проходит через раскрытую
     * папку, берём только попавшие в диапазон дочерние строки.
     */
    function range(row) {
        const items = row.section.rows
        const start = items.findIndex(item => key(item) === anchor)
        const end = items.findIndex(item => key(item) === key(row))
        if (start < 0 || end < 0) {
            return entries(row)
        }

        const files = []
        for (let i = Math.min(start, end); i <= Math.max(start, end); i++) {
            const item = items[i]
            if (i === start || i === end || item.file || !item.open) {
                for (const file of entries(item)) {
                    files.push(file)
                }
            }
        }

        return files
    }

    /**
     * Храним множество путей внутри секции. Повторный выбор папки и файла
     * не удваивает счётчик. Выбор в другой группе начинает новый набор.
     */
    function toggle(row, shift = false, additive = true) {
        const same = current === row.section
        const next = same && additive ? new Set(marked) : new Set()
        const files = shift && same ? range(row) : entries(row)
        const remove = !shift && files.every(f => next.has(f.path))

        for (const file of files) {
            if (remove) {
                next.delete(file.path)
            } else {
                next.add(file.path)
            }
        }

        if (!shift || !same || !anchor) {
            anchor = key(row)
        }
        current = row.section
        marked = next
    }

    function focus(row) {
        marked = new Set()
        current = row.section
        anchor = key(row)
    }
}
