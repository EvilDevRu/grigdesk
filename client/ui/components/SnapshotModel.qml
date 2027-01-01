import QtQuick

// Снимки приходят целиком, но замена массива в ListView сбрасывает прокрутку
// и уничтожает даже неизменившиеся строки. Обновляем их по ключу и номеру повтора.
ListModel {
    id: entries

    property ListView view: null
    required property var rows
    required property var keyFor
    property bool followEnd: false
    property var keys: []
    property var previous: []
    property bool mounted: false
    readonly property ListAnchor anchor: ListAnchor {
        view: entries.view
    }

    // У событий за одну секунду или файлов с одинаковым путём может
    // не быть отдельного ID. Различаем их по порядку внутри одного ключа.
    function rowKeys() {
        const seen = Object.create(null)
        return rows.map((row, index) => {
            const key = keyFor(row, index)
            const occurrence = seen[key] || 0
            seen[key] = occurrence + 1
            return occurrence + ":" + key
        })
    }

    // ListView читает заголовки групп только из роли верхнего уровня.
    // Отдельная секция не меняет точку отсчёта у первой карточки в группе.
    function record(rowData) {
        const field = view?.section.property
        return field ? {
            rowData,
            [field]: rowData[field]
        } : {rowData}
    }

    // Удаляем пропавшие строки с конца, чтобы индексы оставшихся совпадали
    // с рабочим массивом. Непрерывную серию удаляем за одно уведомление.
    function discard(order, incoming) {
        for (let end = order.length; end > 0;) {
            let first = end
            while (first > 0 && !incoming[order[first - 1]]) {
                --first
            }

            if (first < end) {
                entries.remove(first, end - first)
                order.splice(first, end - first)
            }
            end = first - 1
        }
    }

    // Задача может перейти из первой группы в последнюю. Ищем сплошной
    // отрезок соседей и перемещаем меньшую часть за одно уведомление.
    function moveRun(order, next, kept, index) {
        const from = order.indexOf(next[index], kept + 1)
        const gap = from - kept
        let length = 1
        while (from + length < order.length && order[from + length] === next[index + length]) {
            ++length
        }

        if (gap < length) {
            entries.move(index, index + length, gap)
            order.splice(kept + length, 0, ...order.splice(kept, gap))
        } else {
            entries.move(index + gap, index, length)
            order.splice(kept, 0, ...order.splice(from, length))
        }
    }

    // У обычного обновления порядок тот же. Переставляем существующий
    // делегат только при смене места, новые строки вставляем группами.
    function reconcile(next) {
        const values = rows
        const old = previous
        previous = values
        if (keys.length === next.length && keys.every((key, i) => key === next[i])) {
            for (let i = 0; i < next.length; ++i) {
                if (values[i] !== old[i]) {
                    entries.set(i, record(values[i]))
                }
            }
            return
        }

        // На длинной очереди поиск каждого ключа через Map и Set в Qt
        // задерживает кадр. Пустой прототип допускает любое имя строки.
        const order = keys.slice()
        const known = Object.create(null)
        const incoming = Object.create(null)
        for (let i = 0; i < keys.length; ++i) {
            known[keys[i]] = old[i]
        }
        for (const key of next) {
            incoming[key] = true
        }
        discard(order, incoming)

        let kept = 0
        for (let i = 0; i < next.length; ++i) {
            if (known[next[i]] === undefined) {
                const start = i
                while (i + 1 < next.length && known[next[i + 1]] === undefined) {
                    ++i
                }

                entries.insert(start, values.slice(start, i + 1).map(record))
                continue
            }
            if (order[kept] !== next[i]) {
                moveRun(order, next, kept, i)
            }

            if (values[i] !== known[next[i]]) {
                entries.set(i, record(values[i]))
            }
            ++kept
        }
        keys = next
    }

    // Фоновый ответ не прерывает жест. В середине списка сохраняем верхнюю
    // строку, в начале показываем новые задачи, у конца обсуждения — новые ответы.
    function updateRows() {
        if (!mounted) {
            return
        }

        const next = rowKeys()
        if (!view) {
            reconcile(next)
            return
        }

        const initial = !count
        const tail = followEnd && (initial || view.atYEnd)
        const top = view.atYBeginning
        const position = !view.moving && !top && !tail
            ? anchor.capture(index => next.indexOf(keys[index])) : null
        reconcile(next)

        if (view.moving || (initial && !tail)) {
            return
        }
        view.forceLayout()
        if (tail) {
            view.positionViewAtEnd()
        } else if (position) {
            anchor.restore(position.index, position)
        } else if (top && !view.atYBeginning) {
            view.positionViewAtBeginning()
        }
    }

    onRowsChanged: updateRows()
    Component.onCompleted: {
        mounted = true
        updateRows()
    }
}
