import QtQuick

QtObject {
    id: actions

    required property var session
    readonly property var git: session.git
    readonly property var labels: session.labels
    readonly property var backup: git.snapshot?.recovery || null
    readonly property var commands: ({
        stage: "editorStage",
        unstage: "editorUnstage",
        discard: "editorDiscardChanges",
        "clean-new": "editorDeleteNew",
        "delete-new-dir": "editorDeleteFolder",
        shared: "editorIgnoreShared",
        local: "editorIgnoreLocal",
        restore: "editorRestore"
    })

    function indexLabel(section) {
        if (section === "conflicts") {
            return "editorResolve"
        }
        if (section === "untracked") {
            return "editorTrack"
        }
        return section === "staged" ? "editorUnstage" : "editorStage"
    }

    /**
     * Короткое действие по одному файлу сохраняет привычный порядок.
     * Папка, группа и разрешение конфликта требуют сверки состава.
     */
    function index(target) {
        if (target.file && target.section !== "conflicts") {
            git.stage(target.file.path, target.group)
        } else {
            preview(target, target.section === "staged" ? "unstage" : "stage")
        }
    }

    /**
     * Редактирование разрешено во время чтения состава. Повторяем проверку
     * при принятии решения, включая старые имена и открытый .gitignore.
     */
    function available(command, paths) {
        if (session.writing || !session.ready) {
            return false
        }

        if (command !== "unstage" && paths.some(path => session.files.get(path)?.dirty)) {
            session.fail("editorPending")
            return false
        }

        return true
    }

    function title(command, section) {
        return command === "stage" ? indexLabel(section) : commands[command]
    }

    function name(path) {
        return /[\x00-\x1f\x7f]/.test(path) ? JSON.stringify(path) : path
    }

    function describe(entry) {
        const path = name(entry.path)
        const pair = entry.oldPath ? name(entry.oldPath) + " → " + path : path
        return entry.status + "   " + pair
    }

    /**
     * Уведомление живёт над редактором. Для длинного списка оставляем
     * число пропусков и первые пути, чтобы сообщение не закрыло всё окно.
     */
    function skipped(rows) {
        const names = rows.slice(0, 3).map(row => name(row.path).slice(0, 100))
        const count = labels.editorSkippedSelection.replace("{count}", rows.length)

        return [labels.editorSelectionChanged, count, ...names].join("\n")
    }

    /**
     * Файлы для подтверждения приходят с сервера. При смене группы или
     * частичной недоступности требуем заново выбрать актуальный набор.
     */
    function preview(target, command) {
        const ignore = command === "shared" || command === "local"
        const paths = command === "shared" ? target.paths.concat([".gitignore"]) : target.paths
        if (!paths.length || !available(command, paths)) {
            return
        }
        if (ignore && !target.directory && target.paths.length > 500) {
            session.fail("editorIgnoreLimit")
            return
        }

        const label = title(command, target.section)
        const args = {section: target.section}
        if (target.directory && (command === "delete-new-dir" || ignore)) {
            args.directory = target.directory
        } else {
            args.paths = target.paths
        }
        if (ignore) {
            args.target = command
        } else {
            args.action = command
        }

        session.failure = ""
        git.report = ""
        session.operation = label
        session.request(session.action, ignore ? "ignore-preview" : "action-preview", args, data => {
            if (data.excluded?.length || (data.eligible && !data.eligible.length)) {
                git.report = data.excluded.length ? skipped(data.excluded) : labels.editorSelectionChanged
                git.reload()
                return
            }
            const affected = data.eligible ? data.eligible.map(row => row.path) : paths
            for (const entry of data.eligible || []) {
                if (entry.oldPath) {
                    affected.push(entry.oldPath)
                }
            }

            const lines = ignore ? data.rules : data.eligible.map(describe)
            const summary = target.title + (target.row?.dir ? "  ·  " + name(target.path) : "")
            args.token = data.token
            confirm(command, ignore ? "ignore" : "action-execute", args, affected, lines, summary)
        }, reason => {
            session.fail(reason)
            git.reload()
        })
    }

    /**
     * Последнюю операцию отменяем целиком, только в исходной копии.
     * Содержимое исходных файлов и проверка поздних правок остаются на сервере.
     */
    function restore() {
        if (!backup || !available("restore", backup.paths)) {
            return
        }

        const args = {paths: backup.paths, token: backup.token}
        confirm("restore", "action-restore", args, backup.paths, backup.paths.map(name), "")
    }

    /**
     * Команды удаления явно называют область потери данных и время отмены.
     * Окно привязано к папке и версии из ответа, даже если список обновился.
     */
    function confirm(command, kind, args, paths, lines, summary) {
        const label = title(command, args.section)
        const destructive = ["discard", "clean-new", "delete-new-dir"].includes(command)
        const root = session.root
        const titleText = labels[label] + " · " + lines.length
        const detail = labels[label + "Hint"] || ""
        const body = [
            session.repo + "  ·  " + git.branch,
            summary,
            detail,
            destructive ? labels.editorRecoveryHint : "",
            lines.join("\n")
        ].filter(Boolean).join("\n\n")

        session.prompt(titleText, body, labels[label], () => {
            if (root === session.root && available(command, paths)) {
                git.perform(kind, Object.assign({confirmed: true}, args), label)
            }
        }, destructive || command === "restore")
    }
}
