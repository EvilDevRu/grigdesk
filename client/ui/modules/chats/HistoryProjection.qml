import QtQuick

QtObject {
    id: history
    property var first: null
    property var remembered: ({})

    // У последнего запуска ещё нет итога. Пока хронология свёрнута,
    // его реплики показываем обычными строками, при раскрытии — среди вызовов.
    property var pending: []
    property string expandedRun: ""
    readonly property var liveRows: expandedRun && pending[0]?.answer.runId === expandedRun
        ? pending.map(group => Object.assign({}, group.answer, {searchPosition: group.position})) : null

    function toolInfo(label, icon, direct = false) {
        return {
            label,
            icon,
            direct
        }
    }

    /**
     * У штатных действий есть понятная подпись и знак. Строка хода называет
     * действие глаголом, поэтому одна и та же подпись служит живому индикатору,
     * хронологии и поиску. Исходный идентификатор остаётся в подсказке, названия
     * сторонних инструментов не меняем.
     */
    function tool(name, labels) {
        switch (name.replace(/^mcp__(grigdesk-work|factory-status)__/, "")) {
        case "grigdesk_help":
            return toolInfo(labels.chatHelp, "info")
        case "grigdesk_browser":
            return toolInfo(labels.chatBrowser, "browser")
        case "supervised_ssh":
            return toolInfo(labels.chatSsh, "ssh")
        case "supervised_db":
            return toolInfo(labels.chatDb, "db")
        case "grigdesk_vision":
            return toolInfo(labels.chatVision, "image")
        case "Bash":
            return toolInfo(labels.chatCommand, "terminal", true)
        case "Read":
            return toolInfo(labels.chatReadFile, "file", true)
        case "Write":
            return toolInfo(labels.chatCreateFile, "edit", true)
        case "Edit":
        case "NotebookEdit":
            return toolInfo(labels.chatEditFile, "edit", true)
        case "Glob":
            return toolInfo(labels.chatFindFiles, "search")
        case "Grep":
            return toolInfo(labels.chatSearchFiles, "search")
        case "WebSearch":
            return toolInfo(labels.chatWebSearch, "search")
        case "WebFetch":
            return toolInfo(labels.chatWebFetch, "browser")
        case "Agent":
        case "Task":
            return toolInfo(labels.chatSubagent, "spark")
        case "TodoWrite":
            return toolInfo(labels.chatPlan, "changes")
        case "AskUserQuestion":
            return toolInfo(labels.chatAskUser, "chat")
        case "GenerateImage":
            return toolInfo(labels.chatGenerateImage, "image")
        }
        return toolInfo(name || labels.chatTool, "tools")
    }

    /**
     * Строка действия соединяет подпись с публичной деталью вызова. Имя файла
     * и команда продолжают фразу, запрос или вопрос отделены точкой. Без детали
     * остаётся только подпись, неизвестный инструмент — собственное имя.
     * Вид правки меняет глагол для создания и удаления файла.
     */
    function action(name, detail, labels, changeKind = "") {
        let info = tool(name, labels)
        if ((name === "Edit" || name === "NotebookEdit") && changeKind === "add") {
            info = toolInfo(labels.chatCreateFile, info.icon, info.direct)
        } else if ((name === "Edit" || name === "NotebookEdit") && changeKind === "delete") {
            info = toolInfo(labels.chatDeleteFile, info.icon, info.direct)
        }
        if (!detail) {
            return info.label
        }
        return info.label + (info.direct ? " " : "   ·   ") + detail
    }

    /**
     * Живой снимок хода получает ту же хронологию, что сохранённый ответ:
     * вызовы, якоря пояснений и уточнений, счётчик вытеснения раскладываются
     * одной сводкой. Существующие строки обновляются на месте.
     */
    function live(target, turn) {
        const rows = turn?.rows || []
        let updates = rows

        if (liveRows && turn?.runId === expandedRun) {
            // Сохранённое пояснение заменяет текстовый шаг с тем же ключом.
            // У одинаковых по тексту уточнений разные позиции в истории.
            const blocks = new Set(liveRows.map(row => row.blockId).filter(Boolean))

            updates = liveRows.concat(rows.filter(row => !blocks.has(row.blockId)))
        }

        const summary = timeline({
            answer: {actions: turn?.actions || []},
            updates
        })
        syncSteps(target, summary.progress)
        return summary
    }

    function stepId(step) {
        return step.key ? "call:" + step.key : step.searchKey
    }

    /**
     * Порядок вызовов сохраняется, но начало окна может уйти, а между вызовами
     * появиться пояснение. Сдвигаем строки вместе с их раскрытыми превью.
     * При обычном дополнении хвоста набор ключей не нужен.
     */
    function syncSteps(target, steps) {
        let retained
        let i = 0

        while (i < target.count && i < steps.length) {
            const current = stepId(target.get(i))

            if (current === stepId(steps[i])) {
                target.set(i, steps[i])
                ++i
                continue
            }

            if (!retained) {
                retained = new Set(steps.map(step => stepId(step)))
            }

            if (retained.has(current)) {
                target.insert(i, steps[i])
                ++i
            } else {
                target.remove(i)
            }
        }
        for (; i < steps.length; ++i) {
            target.append(steps[i])
        }

        trimTail(target, steps.length)
    }

    function trimTail(target, size) {
        if (target.count > size) {
            target.remove(size, target.count - size)
        }
    }

    function reset() {
        first = null
        pending = []
    }

    /**
     * Только непрерывный хвост без итога можно перенести в живой ход.
     * При догрузке добавляем к нему более ранние реплики до первой границы.
     */
    function visibleGroups(groups, suffix = []) {
        const runId = (suffix[0] || groups[groups.length - 1])?.answer.runId
        let end = groups.length

        while (runId && end > 0) {
            const row = groups[end - 1].answer

            if (row.runId !== runId || !(row.intermediate || row.inTurn)) {
                break
            }

            --end
        }

        pending = groups.slice(end).concat(suffix)

        return liveRows ? groups.slice(0, end) : groups
    }

    /**
     * Переключаем представление уже полученных реплик без запроса истории.
     * Строки до начала хода, курсор и абсолютные позиции остаются прежними.
     */
    function expandLive(target, runId) {
        const wasLive = !!liveRows

        expandedRun = runId

        if (wasLive && !liveRows) {
            target.append(pending.map(group => project(group, false)))
        } else if (!wasLive && liveRows) {
            trimTail(target, target.count - pending.length)
        }
    }

    /**
     * Собираем группы ответов снизу вверх, вычисляя абсолютную position по offset.
     * Уточнение пользователя внутри запуска и промежуточные реплики агента
     * остаются частью того же хода и не отделяют ранние действия от итога.
     */
    function groupsOf(rows, offset, next) {
        const groups = []
        for (let i = rows.length - 1; i >= 0; --i) {
            const row = rows[i]
            const answer = next?.answer
            const sameRun = !!row.runId && row.runId === answer?.runId
            const finalAnswer = answer && answer.role === "assistant" && !answer.intermediate

            if (sameRun && finalAnswer && (row.intermediate || row.inTurn)) {
                // Абсолютное место пояснения сохраняется при догрузке начала хода.
                next.updates.unshift(Object.assign({}, row, {searchPosition: offset + i}))

                continue
            }

            next = {
                answer: row,
                position: offset + i,
                updates: []
            }
            groups.unshift(next)
        }

        return groups
    }

    /**
     * При подгрузке старых сообщений дописываем только первую группу.
     * Её раскрытие и позиции остальных ответов должны сохраниться.
     */
    function prepend(target, rows, offset = 0) {
        const previous = first?.updates.length
        const groups = groupsOf(rows, offset, first)
        if (previous !== first?.updates.length) {
            updateRow(target, 0, first)
        }
        if (groups.length) {
            const visible = !first || first === pending[0] ? visibleGroups(groups, pending) : groups

            if (visible.length) {
                target.insert(0, visible.map(group => project(group, false)))
            }

            first = groups[0]
        }
    }

    /**
     * Передача массива progress в ListModel.set заменяет вложенную модель даже
     * при тех же шагах. У прежней реплики обновляем её отдельно, чтобы Repeater
     * не создавал заново все строки и не запрашивал картинки повторно.
     */
    function updateRow(target, index, group) {
        const old = target.get(index)
        const same = old.role === group.answer.role && old.runId === (group.answer.runId || "")
        const row = project(group, same && old.opened)

        if (same) {
            syncSteps(old.progress, row.progress)
            delete row.progress
        }

        target.set(index, row)
    }

    /**
     * Новые сообщения обычно меняют только хвост. Оставляем на месте видимые
     * строки и раскрытые шаги тех же ответов, в том числе на границе страниц.
     */
    function replace(target, rows, offset) {
        const all = groupsOf(rows, offset, null)
        const groups = visibleGroups(all)

        first = all[0] || null

        for (let i = 0; i < groups.length; ++i) {
            const group = groups[i]
            while (i < target.count && target.get(i).position < group.position) {
                target.remove(i)
            }
            const old = i < target.count ? target.get(i) : null
            if (!old || old.position !== group.position) {
                target.insert(i, project(group, false))
                continue
            }
            updateRow(target, i, group)
        }
        trimTail(target, groups.length)
    }

    /**
     * Строка шага с одинаковым набором полей для ListModel. Живая хронология
     * и история используют одни роли: линейка состояния, дифф, файлы и якорь.
     */
    function blankStep() {
        return {
            key: "",
            searchKey: "",
            title: "",
            detail: "",
            command: "",
            at: 0,
            status: "",
            explanation: false,
            commandPolicy: "",
            user: false,
            messageId: "",
            attachments: [],
            changeKind: "",
            changesJson: "",
            filesJson: "",
            imageSource: "",
            added: 0,
            removed: 0,
            truncated: false,
            omittedChanges: 0,
            hasChanges: false,
            hasFiles: false
        }
    }

    function textStep(text, at, user) {
        const step = blankStep()
        step.title = text
        step.at = at
        step.explanation = !user
        step.user = user
        return step
    }

    /**
     * Уточнение может состоять только из картинки. Внутри хода и в отдельной
     * реплике имена вложений остаются теми же, включая запятые в имени.
     */
    function attachments(row) {
        return Array.from(row.files || [], (name, index) => ({
            fileName: name,
            mediaFile: row.mediaFiles?.[index]?.path || "",
            audioFile: row.mediaFiles?.[index]?.kind === "audio"
        }))
    }

    function listOf(value) {
        if (!value) {
            return []
        }
        if (Array.isArray(value)) {
            return value
        }
        if (typeof value.count === "number" && typeof value.get === "function") {
            const items = []
            for (let i = 0; i < value.count; ++i) {
                items.push(value.get(i))
            }
            return items
        }
        try {
            return Array.from(value)
        } catch (error) {
            return []
        }
    }

    function toolStep(action) {
        const step = blankStep()
        const changes = listOf(action.changes)
        const files = listOf(action.files)
        step.key = action.key || ""
        step.title = action.title || ""
        step.detail = action.detail || ""
        step.command = action.command || ""
        step.at = action.at || 0
        step.status = action.status || ""
        step.imageSource = action.image || ""
        step.changeKind = action.changeKind || (changes.length === 1 ? changes[0].kind || "" : "")
        step.changesJson = changes.length ? JSON.stringify(changes) : ""
        step.filesJson = files.length ? JSON.stringify(files) : ""
        let added = typeof action.added === "number" ? action.added : 0
        let removed = typeof action.removed === "number" ? action.removed : 0
        let truncated = !!action.truncated
        if (typeof action.added !== "number" || typeof action.removed !== "number"
            || typeof action.truncated !== "boolean") {
            let countAdded = 0
            let countRemoved = 0
            let cut = false
            for (const change of changes) {
                countAdded += change.added || 0
                countRemoved += change.removed || 0
                cut = cut || !!change.truncated
                for (const row of change.rows || []) {
                    cut = cut || row.kind === "truncated"
                }
            }
            if (typeof action.added !== "number") {
                added = countAdded
            }
            if (typeof action.removed !== "number") {
                removed = countRemoved
            }
            if (typeof action.truncated !== "boolean") {
                truncated = cut
            }
        }
        step.added = added
        step.removed = removed
        step.truncated = truncated
        step.omittedChanges = action.omittedChanges || 0
        step.hasChanges = changes.length > 0
        step.hasFiles = files.length > 0
        return step
    }

    /**
     * Якорь текстового шага задаёт место пояснения, подтверждённое время
     * уточнения — его место среди действий. Внутри запуска порядок сообщений
     * сервера сохраняется, весь разговор по времени не сортируется.
     */
    function timeline(group) {
        const events = []
        let dropped = 0
        let count = 0
        let failed = false
        for (const action of group.answer.actions || []) {
            if (action.dropped) {
                dropped += action.dropped
            } else {
                events.push(action)
            }
        }
        const anchors = new Map()
        for (let i = 0; i < events.length; ++i) {
            if (events[i].anchor && !anchors.has(events[i].anchor)) {
                anchors.set(events[i].anchor, i)
            }
        }
        const updates = (group.updates || []).map((row, index) => {
            const user = row.role === "user" || row.inTurn === true
            let boundary = events.length
            if (!user && row.blockId && anchors.has(row.blockId)) {
                boundary = anchors.get(row.blockId)
            } else {
                const at = row.sentAt || row.startedAt || row.at || 0
                if (at > 0) {
                    const later = events.findIndex(event => event.at && event.at > at)
                    boundary = later < 0 ? events.length : later
                } else if (!user) {
                    // Старые сохранённые пояснения без якоря и времени шли перед
                    // действиями: не угадываем их место по одному тексту.
                    boundary = 0
                }
            }
            return {row, index, user, boundary}
        })
        updates.sort((left, right) => left.boundary - right.boundary || left.index - right.index)

        const steps = []
        let cursor = 0
        const emit = item => {
            const anchor = item.boundary < events.length ? events[item.boundary] : null
            const at = item.row.sentAt || item.row.startedAt || anchor?.at || 0
            const step = textStep(item.row.text, at, item.user)

            if (item.user) {
                step.messageId = item.row.messageId || ""
                step.attachments = attachments(item.row)
            }

            // Блок пояснения опознаём по идентификатору и в живой строке, и в
            // сохранённой истории: замена на месте не пересоздаёт делегат.
            // Позиция различает лишь одинаковые реплики без блока.
            step.searchKey = item.row.blockId ? "block:" + item.row.blockId
                : "message:" + (item.row.searchPosition ?? item.index)
            steps.push(step)
        }
        for (let k = 0; k <= events.length; ++k) {
            while (cursor < updates.length && updates[cursor].boundary <= k) {
                emit(updates[cursor++])
            }
            if (k === events.length) {
                break
            }
            const action = events[k]
            if (action.anchor) {
                continue
            }
            // Заметка о запрете остаётся на месте события. Она не прибавляет
            // ещё один вызов инструмента к счётчику действий.
            if (action.commandPolicy) {
                const note = blankStep()
                note.commandPolicy = action.commandPolicy
                note.at = action.at || 0
                note.searchKey = "policy:" + k
                steps.push(note)
                failed = true
                continue
            }
            ++count
            failed = failed || action.status === "failed"
            const step = toolStep(action)
            step.searchKey = "tool:" + k + ":" + step.key
            steps.push(step)
        }

        return {
            progress: steps,
            actionCount: count,
            failedAction: failed,
            dropped: dropped
        }
    }

    /**
     * Для ListModel у каждой строки одинаковый набор ролей. Вложения
     * остаются отдельными даже при запятых внутри одного имени.
     */
    function project(group, opened) {
        const answer = group.answer
        const results = Array.from(answer.results || [], item => ({
            path: item?.path || "",
            label: item?.label || "",
            name: item?.name || "",
            kind: item?.kind || ""
        }))

        return Object.assign({
            position: group.position,
            runId: answer.runId || "",
            role: answer.role,
            text: answer.text,
            sentAt: answer.sentAt,
            // Ход, принятый по turnId, сохраняется без времени старта: началом служит
            // первое пояснение или первый вызов с известным временем.
            startedAt: answer.startedAt || group.updates[0]?.startedAt || group.updates[0]?.sentAt
                || group.answer.actions.find(action => action.at)?.at || 0,
            interrupted: !!answer.interrupted,
            stopped: answer.stopped,
            provider: answer.provider,
            modelName: answer.modelName,
            actualModel: answer.actualModel,
            changed: answer.changed,
            files: attachments(answer),
            results: results,
            opened: opened || (!!answer.runId && history.remembered[answer.runId] === true)
        }, timeline(group))
    }
}
