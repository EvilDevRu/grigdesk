import QtQuick

// Никакой связи с настройками агента или полями другого правила. Новая
// тема начинает с безопасных значений и может уточнить общее правило чата.
QtObject {
    id: draft
    property var row: null
    property var value: ({})
    property string initial: ""
    property string confidence: ""
    property string initialConfidence: ""
    property string daily: ""
    readonly property bool dirty: !!row && initial !== JSON.stringify(serialize())
    readonly property bool valid: !!value.project && (!value.automatic
        || (/^(100|[1-9]?[0-9])([.,][0-9]+)?$/.test(confidence)
            && Number(confidence.replace(",", ".")) <= 100
            && /^(100|[1-9]?[0-9])$/.test(daily)))

    // Значения формы хранятся отдельно от снимка правила. Процент округляем
    // только для отображения, чтобы не менять порог при правке другого поля.
    function load(target) {
        row = target
        const rule = target?.rule
        const auto = rule?.autoTask
        initialConfidence = String(Number(((auto?.minConfidence ?? 0.7) * 100).toFixed(8)))
        confidence = initialConfidence
        daily = String(auto?.maxPerDay ?? 10)
        value = {
            project: rule?.project || "",
            group: String(rule?.b24.groupId || ""),
            person: String(rule?.b24.responsibleId || ""),
            priority: String(rule?.b24.priority ?? 1),
            kind: rule?.kind || "bug",
            notify: !!rule?.notifyTaskCreated,
            automatic: !!auto?.enabled
        }
        initial = JSON.stringify(serialize())
    }

    function set(field, data) {
        const next = Object.assign({}, value)
        next[field] = data
        value = next
    }

    // При выключении сохраняем прежние границы. Не даём пустому полю
    // превратиться в нулевой порог, когда человек просто убрал переключатель.
    function serialize() {
        const automatic = value.automatic
        const previous = row?.rule?.autoTask
        return {
            project: value.project,
            chatId: row?.chat.id || null,
            username: row?.chat.id ? null : row?.chat.username || null,
            threadId: row?.thread || null,
            title: row?.chat.title || "",
            kind: value.kind,
            b24: {
                groupId: Number(value.group) || null,
                responsibleId: Number(value.person) || null,
                priority: Number(value.priority)
            },
            autoTask: {
                enabled: automatic,
                minConfidence: automatic && confidence !== initialConfidence
                    ? Number(confidence.replace(",", ".")) / 100
                    : previous?.minConfidence ?? 0.7,
                maxPerDay: automatic ? Number(daily) : previous?.maxPerDay ?? 10
            },
            notifyTaskCreated: value.notify
        }
    }
}
