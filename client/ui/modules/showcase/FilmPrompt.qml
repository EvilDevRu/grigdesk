pragma ComponentBehavior: Bound
import QtQuick

// В серверном контракте для замысла предусмотрен обычный комментарий.
// Текст остаётся читаемым в веб-редакторе без дополнительных служебных полей.
QtObject {
    id: plan
    required property var labels
    readonly property var audiences: [
        {id: "", label: labels.filmNoPreference},
        {id: "users", label: labels.filmUsers},
        {id: "team", label: labels.filmTeam},
        {id: "customer", label: labels.filmCustomer}
    ]
    readonly property var lengths: [
        {id: "", label: labels.filmNoPreference},
        ...["20", "30", "60", "90", "120"].map(value => ({
            id: value, label: labels.filmSeconds.replace("{seconds}", value)
        }))
    ]

    // Поля являются пожеланиями к сценарию. Реальные действия и длительность
    // определяются после проверки плана и озвучки.
    function compose(audience, length, goal, stop) {
        const who = audiences.find(item => item.id === audience)
        const howLong = lengths.find(item => item.id === length)
        return [
            audience && who ? labels.filmAudience + " — " + who.label : "",
            length && howLong ? labels.filmDuration + " — " + howLong.label : "",
            goal.trim(),
            stop.trim() ? labels.filmEnd + " — " + stop.trim() : ""
        ].filter(Boolean).join("\n")
    }

    // Неизвестный формат или другой язык остаётся в поле замысла как есть.
    // Повторное открытие и сохранение не добавляет второго блока указаний.
    function parse(note) {
        const lines = note.split("\n")
        const who = audiences.find(item => item.id && lines[0] === labels.filmAudience + " — " + item.label)
        if (who) {
            lines.shift()
        }
        const duration = lengths.find(item => item.id
            && lines[0] === labels.filmDuration + " — " + item.label)
        if (duration) {
            lines.shift()
        }
        const prefix = labels.filmEnd + " — "
        const stop = lines[lines.length - 1]?.startsWith(prefix) ? lines.pop().slice(prefix.length) : ""
        return {audience: who?.id || "", length: duration?.id || "", goal: lines.join("\n"), stop}
    }

    function key(ref) {
        return ref ? ref.kind + ":" + ref.id : ""
    }

    // Не угадываем профиль по заголовку проекта или номеру чужой карточки.
    // Подсказкой служит единственное точное совпадение среди готовых песочниц.
    function suggest(targets, number) {
        const matches = targets.filter(t => t.ref.kind === "sandbox" && t.ref.id === number
            && t.status === "ready")
        return matches.length === 1 ? key(matches[0].ref) : ""
    }
}
