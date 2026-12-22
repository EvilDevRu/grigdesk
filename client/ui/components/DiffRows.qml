import QtQuick
import GrigDesk.Editor 1.0
import "../theme"

QtObject {
    id: view
    required property var data
    required property bool columns
    readonly property DiffLines oldLines: DiffLines {}
    readonly property DiffLines newLines: DiffLines {}
    readonly property string family: oldLines.family
    readonly property string path: data?.path || ""
    readonly property var before: oldLines.setup(data?.oldContent || "", path, Skin.colors.light)
    readonly property var after: newLines.setup(data?.newContent || "", path, Skin.colors.light)
    readonly property var mapping: sections(data?.blocks || [], before.count, columns)
    readonly property int count: mapping.count
    readonly property int longest: Math.max(before.longest, after.longest)

    /**
     * Во время обновления модели делегат может получить старый номер строки.
     * Отсутствующую сторону и выход за новую границу выводим пустыми.
     */
    function formatted(old, number, opposite) {
        if (!number || number > (old ? before.count : after.count)) {
            return {text: ""}
        }
        return old ? oldLines.line(number, opposite, newLines) : newLines.line(number, opposite, oldLines)
    }

    /**
     * Длинные неизменённые диапазоны не превращаются в массив строк QML.
     * Для виртуального списка храним границы и смещения двух сторон.
     */
    function sections(blocks, total, sideBySide) {
        const spans = []
        const offsets = []
        let count = 0
        let old = 1
        let next = 1
        for (const block of blocks) {
            if (block.oldStart > old) {
                spans.push({count, old, next, index: -1})
                count += block.oldStart - old
            }
            offsets.push(count)
            spans.push({count, old: block.oldStart, next: block.newStart, index: offsets.length - 1})
            count += sideBySide ? Math.max(block.oldCount, block.newCount) : block.oldCount + block.newCount
            old = block.oldStart + block.oldCount
            next = block.newStart + block.newCount
        }
        if (old <= total) {
            spans.push({count, old, next, index: -1})
            count += total - old + 1
        }
        return {count, spans, offsets}
    }

    /**
     * Координаты строк считаются от единицы. В общем виде удалённая строка
     * идёт перед добавленной, рядом показываются в одной позиции.
     */
    function at(index) {
        const spans = mapping.spans
        let low = 0
        let high = spans.length
        while (low + 1 < high) {
            const middle = Math.floor((low + high) / 2)
            if (spans[middle].count <= index) {
                low = middle
            } else {
                high = middle
            }
        }
        const span = spans[low]
        if (!span) {
            return {left: 0, right: 0, piece: -1}
        }
        const offset = index - span.count
        const part = data?.blocks[span.index]
        let left = span.old + offset
        let right = span.next + offset
        let pair = 0
        if (part) {
            const shift = columns ? offset : offset - part.oldCount
            left = offset < part.oldCount ? left : 0
            right = shift >= 0 && shift < part.newCount ? span.next + shift : 0
            if (!columns && left && offset < part.newCount) {
                pair = span.next + offset
            } else if (!columns && right && shift < part.oldCount) {
                pair = span.old + shift
            }
        }
        return {left, right, piece: span.index, pair}
    }
}
