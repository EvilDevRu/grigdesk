import QtQuick
import "../../services"

QtObject {
    id: clock

    property var cues: []
    property real length: 0
    property real position: 0
    property bool follow: true
    property string filter: ""
    property bool plain: false
    property real rate: 1
    property real volume: 0.75
    property bool muted: false
    readonly property int index: locate(position)
    readonly property var current: cues[index]
    readonly property var results: search(filter)
    readonly property string fullText: cues.map(row => row.text).join(" ")
    readonly property string visibleText: filter.trim() ? results.map(row => row.text).join(" ") : fullText
    signal jump(real seconds)

    // Обычное обновление позиции от проигрывателя не должно снова
    // инициировать перемотку. Сигнал посылаем только по действию человека.
    function seek(seconds) {
        position = Math.max(0, Math.min(length, seconds))
        jump(position)
    }

    // Реплики отсортированы по времени, поэтому обновление позиции
    // длинной встречи не требует обхода полного текста на каждом кадре.
    function locate(seconds) {
        let start = 0
        let end = cues.length
        while (start < end) {
            const mid = Math.floor((start + end) / 2)
            if (cues[mid].start <= seconds) {
                start = mid + 1
            } else {
                end = mid
            }
        }
        return start - 1
    }

    function search(value) {
        const word = value.trim().toLocaleLowerCase()
        return word ? cues.filter(row => row.text.toLocaleLowerCase().includes(word)) : cues
    }

    // Индекс из ответа модели относится к полной расшифровке. Фильтр
    // меняет только видимый список и не изменяет связи с задачами.
    function load(rows, duration) {
        position = 0
        length = duration
        cues = rows.map((row, i) => Object.assign({number: i + 1}, row))
        filter = ""
        plain = false
        follow = true
    }

    function time(seconds) {
        return Format.mediaTime(seconds)
    }
}
