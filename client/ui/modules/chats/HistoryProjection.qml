import QtQuick

QtObject {
    id: history
    property var first: null

    function toolInfo(label, icon) {
        return {
            label,
            icon
        }
    }

    /**
     * У штатных действий есть понятная подпись и знак. Исходный идентификатор
     * остаётся в подсказке и поиске. Названия сторонних инструментов не меняем.
     */
    function tool(name, labels) {
        switch (name.replace(/^mcp__(grigdesk-work|factory-status)__/, "")) {
        case "grigdesk_help":
            return toolInfo(labels.chatHelp, "info")
        case "grigdesk_browser":
            return toolInfo(labels.browser, "browser")
        case "supervised_ssh":
            return toolInfo(labels.ssh, "ssh")
        case "supervised_db":
            return toolInfo(labels.db, "db")
        case "grigdesk_vision":
            return toolInfo(labels.chatVision, "image")
        case "Bash":
            return toolInfo(labels.terminal, "terminal")
        case "Read":
            return toolInfo(labels.chatReadFile, "file")
        case "Edit":
            return toolInfo(labels.chatEditFile, "edit")
        case "WebSearch":
            return toolInfo(labels.chatWebSearch, "search")
        case "GenerateImage":
            return toolInfo(labels.chatGenerateImage, "image")
        }
        return toolInfo(name || labels.chatTool, "tools")
    }

    /**
     * Собираем группы ответов снизу вверх, вычисляя абсолютную position по offset.
     * На границе порций промежуточные строки дополняют updates группы next.
     */
    function groupsOf(rows, offset, next) {
        const groups = []
        for (let i = rows.length - 1; i >= 0; --i) {
            const row = rows[i]
            const answer = next?.answer
            if (row.intermediate && row.runId && row.runId === answer?.runId
                && answer.role === "assistant" && !answer.intermediate) {
                next.updates.unshift(row)
            } else {
                next = {
                    answer: row,
                    position: offset + i,
                    updates: []
                }
                groups.unshift(next)
            }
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
            target.set(0, project(first, target.get(0).opened))
        }
        if (groups.length) {
            target.insert(0, groups.map(group => project(group, false)))
            first = groups[0]
        }
    }

    /**
     * Новые сообщения обычно меняют только хвост. Оставляем на месте видимые
     * строки и раскрытые шаги тех же ответов, в том числе на границе страниц.
     */
    function replace(target, rows, offset) {
        const groups = groupsOf(rows, offset, null)
        first = groups[0] || null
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
            const same = old.role === group.answer.role && old.runId === group.answer.runId
            target.set(i, project(group, same && old.opened))
        }
        if (target.count > groups.length) {
            target.remove(groups.length, target.count - groups.length)
        }
    }

    /**
     * Якорь текстового шага задаёт место пояснения в хронологии. Для старых
     * ответов без якоря сохраняем порядок сообщений и не угадываем их по тексту.
     */
    function timeline(group) {
        const steps = []
        const updates = group.updates
        const positions = new Map()
        for (let i = 0; i < updates.length; ++i) {
            if (updates[i].blockId) {
                positions.set(updates[i].blockId, i)
            }
        }

        let cursor = 0
        let count = 0
        let failed = false
        let dropped = 0
        for (const action of group.answer.actions) {
            if (action.dropped) {
                dropped += action.dropped
            } else if (action.anchor) {
                const end = positions.get(action.anchor)
                while (cursor <= end) {
                    steps.push(explanation(updates[cursor++], action.at))
                }
            } else {
                ++count
                failed = failed || action.status === "failed"
                steps.push({
                    title: action.title,
                    at: action.at,
                    status: action.status,
                    explanation: false
                })
            }
        }
        const rest = updates.slice(cursor).map(row => explanation(row, 0))

        return {
            progress: markSeries(cursor ? steps.concat(rest) : rest.concat(steps)),
            actionCount: count,
            failedAction: failed,
            dropped: dropped
        }
    }

    /**
     * Серия объединяет по виду только соседние подтверждённые вызовы.
     * Каждый шаг остаётся отдельной целью поиска, с собственным временем.
     */
    function markSeries(steps) {
        let start = 0
        while (start < steps.length) {
            const first = steps[start]
            let end = start + 1
            if (first.status === "done" && first.title) {
                while (end < steps.length && steps[end].status === "done"
                    && steps[end].title === first.title) {
                    ++end
                }
            }
            for (let i = start; i < end; ++i) {
                steps[i].seriesStart = start
                steps[i].seriesSize = end - start
            }
            start = end
        }
        return steps
    }

    function explanation(row, at) {
        return {
            title: row.text,
            at: row.sentAt || row.startedAt || at,
            status: "",
            explanation: true
        }
    }

    /**
     * Для ListModel у каждой строки одинаковый набор ролей. Вложения
     * остаются отдельными даже при запятых внутри одного имени.
     */
    function project(group, opened) {
        const answer = group.answer
        const files = Array.from(answer.files, (name, index) => ({
            fileName: name,
            mediaFile: answer.mediaFiles?.[index] || ""
        }))

        return Object.assign({
            position: group.position,
            runId: answer.runId || "",
            role: answer.role,
            text: answer.text,
            sentAt: answer.sentAt,
            startedAt: answer.startedAt || group.updates[0]?.startedAt || 0,
            stopped: answer.stopped,
            provider: answer.provider,
            modelName: answer.modelName,
            actualModel: answer.actualModel,
            changed: answer.changed,
            files: files,
            opened: opened
        }, timeline(group))
    }
}
