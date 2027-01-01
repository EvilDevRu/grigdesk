import QtQuick
import QtQuick.Controls.Basic

ListView {
    clip: true
    ScrollBar.vertical: ScrollBar {}

    /**
     * Все изменившиеся строки лежат ниже нажатой папки. При замене
     * модели сохраняем видимое место и ограничиваем его новой высотой.
     */
    function toggle(row) {
        const offset = contentY - originY

        row.section.toggle(row.path)
        forceLayout()
        contentY = originY + Math.min(offset, Math.max(0, contentHeight - height))
    }

    /**
     * После смены вида ищем открытое сравнение среди видимых файлов.
     * Свёрнутые вручную папки остаются закрытыми и для выбранного файла.
     */
    function revealFile(matches, rows = model) {
        const index = rows.findIndex(row => row.file && matches(row))

        if (index < 0) {
            return
        }

        currentIndex = index
        forceLayout()
        // Пока дальняя строка не создана, ListView оценивает её положение
        // по средней высоте. Уточняем границы после создания самой строки.
        if (!itemAtIndex(index)) {
            positionViewAtIndex(index, ListView.Center)
        }

        positionViewAtIndex(index, ListView.Contain)
    }
}
