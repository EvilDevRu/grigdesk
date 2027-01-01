import QtQuick

// Привязка видимой строки к верхнему краю списка. Владелец решает,
// как найти её новый индекс в данных или в виртуальной нумерации.
QtObject {
    required property ListView view

    // У заголовка группы нет индекса. В видимой части списка находим
    // ближайшую строку под ним, не предполагая фиксированной высоты заголовка.
    function belowHeading(x) {
        let edge = view.contentY + view.height
        let index = -1
        for (const child of view.contentItem.children) {
            if (child.y < view.contentY || child.y >= edge) {
                continue
            }

            const candidate = view.indexAt(x, child.y)
            if (candidate >= 0) {
                index = candidate
                edge = child.y
            }
        }
        return index
    }

    // Учитываем отступ делегата сбоку и зазор между карточками. Если
    // верхняя строка исчезла, держим на месте следующую видимую строку.
    function capture(locate = null) {
        const x = view.width / 2
        let index = view.indexAt(x, view.contentY)
        if (index < 0 && view.spacing) {
            index = view.indexAt(x, view.contentY + view.spacing)
        }
        if (index < 0 && view.section.property
                && (!view.headerItem || view.headerItem.y + view.headerItem.height <= view.contentY)) {
            index = belowHeading(x)
        }

        while (index >= 0 && index < view.count) {
            const item = view.itemAtIndex(index)
            if (!item || item.y >= view.contentY + view.height) {
                break
            }

            const target = locate ? locate(index) : index
            if (target >= 0) {
                return {
                    index: target,
                    offset: view.contentY - item.y,
                    height: item.height
                }
            }
            ++index
        }
        return null
    }

    // После перестановки далёкой строки её ещё может не быть в окне.
    // Не трогаем contentY без необходимости, даже на один кадр.
    function restore(index, position) {
        if (!view.itemAtIndex(index)) {
            view.positionViewAtIndex(index, ListView.Beginning)
        }

        const item = view.itemAtIndex(index)
        if (!item) {
            return
        }

        // Перенос названия внутри Layout может изменить высоту только
        // в конце кадра. Завершаем раскладку одной читаемой строки сейчас.
        if (position.offset > 0) {
            const layout = item.anchorLayout || item
            layout.ensurePolished()
        }

        // Если прежней точки уже нет в укороченной строке, оставляем
        // на экране тот же нижний край и не сдвигаем следующие строки.
        const offset = position.offset < item.height ? position.offset
            : Math.max(0, item.height - (position.height - position.offset))
        if (view.contentY !== item.y + offset) {
            const remaining = Math.max(0, view.contentHeight + view.bottomMargin - view.height)
            const limit = view.originY + remaining
            view.contentY = Math.max(view.originY, Math.min(item.y + offset, limit))
        }
    }

    // У виртуального сравнения модель задаётся одним числом. Его замена
    // сбрасывает ListView, поэтому возвращаемся к читаемой строке до отрисовки.
    function resize(count) {
        const current = view.count && !view.atYBeginning ? capture() : null
        view.model = count
        if (count && current) {
            view.forceLayout()
            restore(Math.min(current.index, count - 1), current)
        }
    }
}
