import QtQuick

QtObject {
    id: viewer
    required property var git
    readonly property var session: git.session
    readonly property var files: session.files
    property var data: null
    property var details: null
    property var conflict: null
    property string origin: "editorOurs"
    property string target: "editorTheirs"
    property int index: 0
    readonly property var blocks: data?.blocks || []
    readonly property var piece: blocks[index]
    readonly property var atoms: selectedAtoms(details, piece)
    readonly property bool canStage: !!atoms.length && !session.writing
        && (data?.group === "staged" || !files.get(data?.path)?.dirty)
    signal jump(int index)

    /**
     * Снимок текста и разрешение менять часть индекса приходят независимо.
     * При уходе отзываем оба запроса и ссылку на прежний блок.
     */
    function close() {
        session.diff.reset()
        session.partial.reset()
        details = null
        conflict = null
        data = null
        index = 0
    }

    /**
     * Переход циклический, в том числе из первого блока в последний.
     * Сам список получает координаты с учётом текущей раскладки колонок.
     */
    function move(step) {
        if (blocks.length) {
            index = (index + step + blocks.length) % blocks.length
            jump(index)
        }
    }

    /**
     * При переходе с поля номеров выбираем блок у запрошенной строки.
     * Обычный выбор из списка изменений начинается с первого блока.
     */
    function present(result, group, line = 0) {
        data = Object.assign({group}, result)
        session.surface.showDocument()
        index = Math.max(0, blocks.findIndex(b => b.newStart + Math.max(b.newCount, 1) > line))
        jump(index)
    }

    /**
     * Стороны сравнения и операции над индексом приходят раздельно.
     * Разрешаем перенос только при совпадении отпечатка обеих версий.
     */
    function show(args, line = 0) {
        close()
        session.failure = ""
        if (args.group !== "commits" && git.mark(args.path) === "U") {
            session.request(session.diff, "conflict", {path: args.path}, result => {
                conflict = result
                origin = "editorOurs"
                target = "editorTheirs"
                versions()
            })
            return
        }
        session.request(session.diff, "file-diff", args, result => {
            present(result, args.group, line)
            if (args.group !== "commits" && result.fingerprint) {
                session.request(session.partial, "partial-diff", args, snapshot => {
                    if (snapshot.fingerprint === result.fingerprint) {
                        details = snapshot
                    }
                }, () => {})
            }
        })
    }

    /**
     * Рабочие буферы сравниваются в памяти. При выборе сторон конфликта
     * оставляем доступным исходный снимок всех его версий.
     */
    function compare(path, baseline, content, group) {
        if (group !== "conflict") {
            close()
        }
        session.request(session.diff, "compare", {path, baseline, content}, result => present(result, group))
    }

    /**
     * Обе стороны берём из одного ответа о конфликте. Пользователь
     * может менять порядок сравнения без повторного чтения дерева.
     */
    function versions() {
        const sides = {
            editorOurs: conflict.ours,
            editorTheirs: conflict.theirs,
            editorBase: conflict.base,
            editorWork: conflict.work
        }
        compare(conflict.path, sides[origin].content, sides[target].content, "conflict")
    }

    /**
     * Алгоритмы выравнивания текста в окне и Git могут выбрать разные строки.
     * Разрешаем только полное совпадение диапазонов атомов исходного патча.
     */
    function selectedAtoms(snapshot, block) {
        if (!snapshot || !block) {
            return []
        }
        const ids = []
        let old = 0
        let next = 0
        for (const hunk of snapshot.hunks) {
            for (const atom of hunk.atoms) {
                const left = atom.oldLine >= block.oldStart && atom.oldLine < block.oldStart + block.oldCount
                const right = atom.newLine >= block.newStart && atom.newLine < block.newStart + block.newCount
                if (!left && !right) {
                    continue
                }
                if ((atom.oldLine && !left) || (atom.newLine && !right)) {
                    return []
                }
                old += left ? 1 : 0
                next += right ? 1 : 0
                ids.push(atom.id)
            }
        }
        return old === block.oldCount && next === block.newCount ? ids : []
    }

    /**
     * Идентификаторы атомов действуют только вместе с токеном снимка.
     * Направление берём из той же группы, которая показана над сравнением.
     */
    function stageBlock() {
        if (canStage) {
            const args = {path: data.path, group: data.group, atoms, token: details.token}
            const label = data.group === "work" ? "editorStageBlock" : "editorUnstageBlock"
            git.perform("partial-index", args, label)
        }
    }
}
