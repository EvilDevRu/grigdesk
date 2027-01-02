import QtQuick

QtObject {
    id: git
    required property var session
    readonly property var labels: session.labels
    readonly property var files: session.files
    readonly property var surface: session.surface
    readonly property var work: snapshot?.files || []
    readonly property var staged: snapshot?.staged || []
    readonly property var log: snapshot?.log || []
    readonly property string branch: snapshot?.branch || session.tree?.branch || session.repo
    readonly property var upstream: snapshot?.tracking
    readonly property string tracking: (upstream?.ahead ? "  ↑" + upstream.ahead : "")
        + (upstream?.behind ? "  ↓" + upstream.behind : "")
    readonly property var changes: new Map(staged.concat(work).map(row => [row.path, row.status]))
    readonly property int count: changes.size
    readonly property Comparison viewer: Comparison { git: git }
    readonly property var review: viewer.data

    property var snapshot: null
    property string failure: ""
    property string message: ""
    property bool amend: false
    property string tab: "changes"
    property var turn: null
    property string turnPreview: ""
    property string historyPath: ""
    property string query: ""
    property var entries: []
    property var commit: null
    property var detail: null
    property var marks: []
    property string markGroup: ""
    property string report: ""
    signal beforeReload()

    onTabChanged: turnPreview = ""

    function mark(path) {
        return changes.get(path) || ""
    }

    /**
     * Сначала получаем общий список, содержимое запрашиваем только
     * для активной вкладки и открытого сравнения.
     */
    function reload() {
        if (!session.ready) {
            return
        }

        session.request(session.status, "git", {}, result => {
            beforeReload()
            snapshot = result
            failure = ""
            annotate()
            previewWhenReady()
        }, reason => {
            failure = reason
            snapshot = null
            previewWhenReady()
        })
    }

    /**
     * После получения статуса открываем первый путь один раз. Если пользователь
     * уже выбрал другой документ или сравнение, сохраняем его выбор.
     */
    function previewWhenReady() {
        if (!turnPreview || session.status.busy) {
            return
        }

        const path = turnPreview

        turnPreview = ""

        if (surface.panel !== "git" || session.loadingDocument || review) {
            return
        }

        const group = groupOf(path)

        if (group) {
            viewer.show({path, group})
        } else {
            files.open(path)
        }
    }

    /**
     * Для пути с двумя изменениями метка в коде показывает отличие от индекса.
     * При чистом файле можно увидеть уже подготовленное изменение.
     */
    function groupOf(path) {
        if (work.some(row => row.path === path)) {
            return "work"
        }
        return staged.some(row => row.path === path) ? "staged" : ""
    }

    /**
     * Из поля номеров и меню файла открывается подходящая группа текущего статуса.
     * Для неизменённого пути оставляем документ в фокусе.
     */
    function reviewPath(path, line = 0) {
        const group = groupOf(path)
        if (!group) {
            session.fail("editorNoText")
        } else {
            viewer.show({path, group}, line)
        }
    }

    function endReview() {
        turnPreview = ""
        viewer.close()
    }

    function compareDisk(pane) {
        viewer.compare(pane.path, pane.external.content, pane.value(), "disk")
    }

    /**
     * Метки принадлежат конкретной версии и группе. После изменения
     * индекса или переключения файла старое чтение уже не используется.
     */
    function annotate() {
        const file = files.current
        session.marks.reset()
        marks = []
        markGroup = file ? groupOf(file.path) : ""
        if (!file) {
            return
        }

        file.marks = {}
        if (!markGroup || file.dirty) {
            return
        }
        const path = file.path
        session.request(session.marks, "file-diff", {path, group: markGroup}, data => {
            if (files.current !== file || file.dirty || data.newContent !== file.value()) {
                return
            }
            const result = {}
            marks = data.blocks
            for (const piece of marks) {
                const end = piece.newStart + Math.max(1, piece.newCount)
                for (let i = piece.newStart; i < end; i++) {
                    const line = Math.min(file.tools.lineCount, i)
                    result[line] = piece.newCount === 0 ? "-" : piece.oldCount === 0 ? "+" : "~"
                }
            }
            file.marks = result
        }, () => {})
    }

    /**
     * В сравнении переходим между блоками, в тексте между метками поля номеров.
     * При несохранённых изменениях координаты дисковой версии устарели.
     */
    function move(step) {
        if (review) {
            viewer.move(step)
            return
        }
        if (marks.length && files.current && !files.current.dirty) {
            const line = files.current.line
            const next = step > 0 ? marks.find(b => b.newStart > line) || marks[0]
                : marks.slice().reverse().find(b => b.newStart < line) || marks[marks.length - 1]
            files.current.go(next.newStart)
        }
    }

    /**
     * Перед открытием истории всей копии сбрасываем фильтры файла и коммита.
     * Запоздавший ответ из предыдущего режима не должен менять список.
     */
    function logView() {
        session.history.reset()
        tab = "log"
        historyPath = ""
        query = ""
        commit = null
        detail = null
        entries = []
        surface.showPanel("git")
    }

    /**
     * Поиск и обычная история используют один канал. Пока человек печатает,
     * сбрасываем предыдущий ответ и не подставляем старые строки под новый запрос.
     */
    function searchLog(value) {
        session.history.reset()
        entries = []
        query = value
        if (value.trim().length >= 2) {
            pause.restart()
        } else {
            pause.stop()
        }
    }

    readonly property Timer pause: Timer {
        interval: 300
        onTriggered: {
            const text = git.query.trim()
            if (text.length >= 2 && !git.historyPath && !git.detail) {
                git.session.request(git.session.history, "commit-search", {search: text},
                    result => git.entries = result)
            }
        }
    }

    /**
     * Базу и вершину ветки определяет сервер. Дальнейший просмотр файлов
     * использует тот же диапазон коммитов, даже если изменится HEAD.
     */
    function wholeBranch() {
        logView()
        session.request(session.history, "branch-diff", {}, data => {
            commit = {subject: labels.editorBranchDiff + "  ·  " + branch}
            detail = data
        })
    }

    function fileHistory(path) {
        logView()
        historyPath = path
        session.request(session.history, "file-log", {path}, data => entries = data)
    }

    /**
     * Строка истории файла содержит путь с учётом переименований. Из общего
     * журнала сначала получаем список файлов выбранного коммита.
     */
    function showCommit(row) {
        if (!row?.hash || /^0+$/.test(row.hash)) {
            return
        }
        if (row.path && row.base) {
            viewer.show({path: row.path, group: "commits", base: row.base, to: row.hash})
            return
        }
        logView()
        session.request(session.history, "commits-diff", {to: row.hash}, data => {
            commit = row
            detail = data
        })
    }

    /**
     * Подтверждение получает снимок текста сообщения, флага amend и назначения.
     * Список файлов коммита берём только из текущего индекса.
     */
    function confirm(kind, label) {
        if (session.writing) {
            return
        }
        const args = {confirmed: true}
        let body = branch + "  ·  " + session.repo
        if (kind === "commit" || kind === "commit-message") {
            args.version = snapshot?.indexVersion || ""
            if (!args.version) {
                body += "\n\n" + labels.editorIndexLegacy
            }
        }
        if (kind === "commit") {
            args.message = message.trim()
            args.amend = amend
            body += "\n\n" + args.message + "\n\n" + staged.map(row => row.path).join("\n")
        } else if (kind === "commit-message") {
            body += "\n\n" + labels.editorGenerateHint
            body += "\n\n" + staged.map(row => row.path).join("\n")
        } else if (upstream?.upstream) {
            body += "\n\n" + upstream.upstream + tracking
        }
        session.prompt(labels[label], body, labels.confirm, () => perform(kind, args, label))
    }

    /**
     * Добавить можно только сохранённый файл. Снятие из индекса сохраняет
     * как рабочую версию на диске, так и текст открытой вкладки.
     */
    function stage(path, group) {
        if (group === "work" && files.get(path)?.dirty) {
            session.fail("editorPending")
            return
        }
        const unstaging = group === "staged"
        perform(unstaging ? "unstage" : "stage", {path}, unstaging ? "editorUnstage" : "editorStage")
    }

    /**
     * Изменение индекса не перезагружает документы. После записи на диск
     * сверяем версии открытых файлов и заново читаем раскрытые каталоги.
     */
    function afterAction(kind, args, data) {
        if (kind === "action-restore") {
            files.checkPaths(args.paths)
        } else if (kind === "ignore" && args.target === "shared") {
            files.checkPaths([".gitignore"])
        } else if (["discard", "clean-new", "delete-new-dir"].includes(args.action)) {
            files.checkPaths(data.completed.map(row => row.path))
            if (data.ok && args.action === "delete-new-dir") {
                surface.sidebar.tree.forgetDirectory(args.directory)
            }
        } else if (kind !== "pull" && kind !== "ignore") {
            reload()
            return
        }

        session.refresh()
    }

    /**
     * Одновременная запись файла и индекса запрещена. После ошибки запрашиваем
     * свежую сводку без автоматического повтора изменяющей команды.
     */
    function perform(kind, args, label) {
        if (session.writing || !session.ready) {
            return
        }
        session.operation = label
        session.failure = ""
        report = ""
        session.request(session.action, kind, args, data => {
            if (kind === "commit-message") {
                message = data.title
                return
            }
            if (kind === "commit") {
                message = ""
                amend = false
            }
            if (kind === "action-execute" && !data.ok) {
                report = labels.editorPartialFailure.replace("{done}", data.completed.length)
                    .replace("{failed}", data.failed.length).replace("{left}", data.unattempted.length)
                    + "\n" + (data.failed[0] || data.unattempted[0]).path.slice(0, 100)
            }
            endReview()
            afterAction(kind, args, data)
        }, error => {
            session.fail(error)
            reload()
        })
    }

    readonly property Connections events: Connections {
        target: git.session
        function onRefresh() {
            git.reload()
        }

        /**
         * Черновик коммита и адреса сравнения действуют только в одной копии.
         * При смене области закрываем просмотр вместе с его токенами индекса.
         */
        function onReset() {
            git.snapshot = null
            git.failure = ""
            git.report = ""
            git.tab = "changes"
            git.turn = null
            git.message = ""
            git.amend = false
            git.historyPath = ""
            git.query = ""
            git.entries = []
            git.detail = null
            git.commit = null
            git.endReview()
        }
    }
    readonly property Connections documents: Connections {
        target: git.files
        function onSelected() {
            git.annotate()
        }
    }
}
