import QtQuick

// Для вертикальных выдач без курсора клавиатуры не выбираем строку
// автоматически. Явная смена фильтра начинает новую выдачу с начала.
ListView {
    id: list

    required property var rows
    required property var keyFor
    property bool followEnd: false
    property string filterKey: ""
    property var savedPosition: null
    property bool partial: false
    readonly property bool laidOut: visible && width > 0 && height > 0

    currentIndex: -1
    boundsBehavior: Flickable.StopAtBounds
    clip: true
    model: SnapshotModel {
        view: list
        rows: list.rows
        keyFor: list.keyFor
        followEnd: list.followEnd
    }

    // Запоминаем ключ и видимую часть строки. Если к возвращению
    // строка исчезнет, приблизим место по прежнему расстоянию от начала.
    function rememberPosition() {
        if (savedPosition || !count || atYBeginning) {
            return savedPosition
        }

        const row = model.anchor.capture()
        return {
            key: row ? model.keys[row.index] : null,
            offset: row?.offset || 0,
            height: row?.height || 0,
            distance: Math.max(0, contentY - originY)
        }
    }

    // Источники отвечают независимо. Как только пришла нужная строка,
    // восстанавливаем её один раз. Запасную позицию применяем в самом конце.
    function restorePosition() {
        if (!savedPosition || moving || !laidOut) {
            return
        }

        const index = model.keys.indexOf(savedPosition.key)
        if (index < 0 && partial) {
            return
        }
        forceLayout()
        if (index >= 0) {
            model.anchor.restore(index, savedPosition)
        } else if (count) {
            const last = Math.max(0, contentHeight - height)
            contentY = originY + Math.min(savedPosition.distance, last)
        }
        savedPosition = null
    }

    function resetPosition() {
        savedPosition = null
        positionViewAtBeginning()
    }

    // Быстрый источник может успеть раньше первой раскладки страницы.
    // У списка нулевого размера ещё нет делегата для точного смещения.
    onLaidOutChanged: {
        if (laidOut && count && savedPosition) {
            Qt.callLater(restorePosition)
        }
    }
    onMovementStarted: savedPosition = null
    onFilterKeyChanged: resetPosition()
}
