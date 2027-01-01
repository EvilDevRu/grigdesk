import QtQuick
import "../../services"

// Пассивный обработчик отдаёт перетаскивание выделению и прокрутке.
// У ссылки координаты считаем внутри того же TextEdit, который её нарисовал.
TapHandler {
    id: trigger

    required property var menu
    readonly property TextEdit input: parent as TextEdit
    property string messageSource: ""
    property string blockLabel: ""
    property bool draft: false

    enabled: !!menu && (draft ? !input.readOnly || input.length > 0 : !!messageSource || !!blockLabel)
    acceptedButtons: Qt.LeftButton | Qt.RightButton
    onTapped: (eventPoint, button) => {
        if (button === Qt.RightButton) {
            menu.show(trigger, eventPoint.position, false)
        }
    }
    onLongPressed: menu.show(trigger, point.position, false)

    /**
     * Без мыши открываем меню у начала выделения или курсора. Для ссылки
     * нужна точка внутри строки, а не на нижней границе прямоугольника.
     */
    function handle(event) {
        if (!enabled || !Commands.contextMenu(event)) {
            return false
        }

        const rect = input.positionToRectangle(input.selectionStart)
        menu.show(trigger, Qt.point(rect.x, rect.y + rect.height / 2), true)
        return true
    }
}
