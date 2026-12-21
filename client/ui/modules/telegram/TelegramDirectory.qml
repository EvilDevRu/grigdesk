import QtQuick

// Из услышанных чатов и сохранённых правил получается один каталог. Правила
// по имени и темы, уже исчезнувшие из архива, по-прежнему можно редактировать.
QtObject {
    id: directory
    required property var chats
    required property var rules
    required property var topics
    required property var labels
    property var manual: null
    property var expanded: ({})
    property string search: ""
    property string project: ""
    property bool uncovered: false

    readonly property var groups: collect()
    readonly property var addresses: flatten(false)
    readonly property var targets: flatten(true)

    // При подсчёте адресов не дублируем форум, если у него есть только
    // правила тем. Сам родитель всегда остаётся доступен для перехода.
    function flatten(counting) {
        const rows = []
        for (const group of groups) {
            if (!counting || group.rule || !group.children.length) {
                rows.push(group)
            }
            for (const topic of group.children) {
                rows.push(topic)
            }
        }
        return rows
    }
    readonly property int missing: targets.filter(row => !row.effective).length
    readonly property var rows: filterRows()

    function username(value) {
        return String(value || "").replace(/^@/, "").toLowerCase()
    }

    function key(chat, thread) {
        return String(chat.id || "@" + username(chat.username)) + "/" + (thread || 0)
    }

    function match(chat, rule) {
        return (chat.id && rule.chatId === chat.id)
            || (!!chat.username && username(chat.username) === username(rule.username))
    }

    // Вид чата служит запасной подписью, когда проект ещё не назначен.
    // Для частного диалога он также помогает выбрать служебную личку.
    function typeLabel(chat) {
        if (chat.type === "private") {
            return labels.tgPrivate
        }
        if (chat.type === "channel") {
            return labels.tgChannel
        }
        return chat.isForum ? labels.tgForum : labels.tgGroup
    }

    // Сначала ищем точный адрес. Правило всего форума даёт тему для чтения,
    // но его изменение из дочерней строки не должно затронуть соседние темы.
    function address(chat, topic, parent) {
        const thread = topic?.id || 0
        const index = rules.findIndex(row => match(chat, row) && (row.threadId || 0) === thread)
        const rule = rules[index] || null
        const title = topic ? (topic.title || labels.tgTopicNumber.replace("{id}", String(thread)))
            : chat.title || (chat.username ? "@" + username(chat.username) : String(chat.id))
        return {
            key: key(chat, thread),
            index,
            rule,
            chat,
            thread,
            title,
            effective: rule || parent?.rule || null,
            parentTitle: parent?.title || "",
            lastAt: topic ? topic.lastAt : chat.lastAt,
            children: [],
            forum: !thread && chat.isForum,
            type: typeLabel(chat)
        }
    }

    // Настоящие названия тем имеют приоритет над числовыми подписями
    // сохранённых правил. В каталоге нет текстов самих сообщений.
    function collect() {
        const all = Array.from(chats)
        const extra = manual ? rules.concat([manual]) : rules
        for (const row of extra) {
            if (!all.some(chat => match(chat, row))) {
                all.push({
                    id: row.chatId || 0,
                    username: row.username,
                    title: row.title,
                    isForum: !!row.threadId,
                    synthetic: true
                })
            }
        }
        return all.map((chat, position) => {
            const parent = address(chat, null, null)
            parent.position = position
            const heard = Array.from(topics[String(chat.id)] || [])
            for (const row of extra) {
                if (row.threadId && match(chat, row) && !heard.some(topic => topic.id === row.threadId)) {
                    heard.push({id: row.threadId})
                }
            }
            parent.children = heard.map(topic => address(chat, topic, parent))
            parent.forum = parent.forum || parent.children.length > 0
            parent.assigned = !!parent.rule || parent.children.some(topic => !!topic.rule)
            return parent
        })
    }

    function isOpen(group) {
        return !!search.trim() || !!project || uncovered || !!expanded[group.key]
    }

    function toggle(group) {
        const next = Object.assign({}, expanded)
        next[group.key] = !expanded[group.key]
        expanded = next
    }

    // Совпавшая тема остаётся внутри своего форума, даже когда его название
    // не подошло. Поиск раскрывает группы на время, не меняя ручной выбор.
    function filterRows() {
        const query = search.trim().toLowerCase()
        const textMatch = row => [row.title, row.chat.username, row.chat.id, row.thread]
            .filter(Boolean).join(" ").toLowerCase().includes(query)
        const fits = row => (!uncovered || !row.effective)
            && (!project || row.effective?.project === project)
        const known = []
        const other = []
        for (const group of groups) {
            const parentMatch = textMatch(group)
            const children = group.children.filter(item => fits(item) && (parentMatch || textMatch(item)))
            const parentShown = fits(group) && parentMatch && !(uncovered && group.children.length)
            if (!parentShown && !children.length) {
                continue
            }
            const result = group.assigned && !uncovered ? known : other
            result.push(group)
            if (isOpen(group)) {
                for (const child of children) {
                    result.push(child)
                }
            }
        }
        if (other.length && !uncovered && !project) {
            known.push({heading: true, title: labels.tgNoRule})
        }
        return known.concat(other)
    }
}
