pragma ComponentBehavior: Bound

import QtQuick
import QtTest
import "../../client/ui/components"

Item {
    width: 360
    height: 110

    EditableCaption {
        id: caption
        width: parent.width
        labels: ({
            rename: "Переименовать",
            clear: "Очистить",
            apply: "Применить"
        })
        fieldName: "name"
        value: ""
        text: value || "Автоматическая подпись"
        onSubmitted: saving = true
    }

    Search {
        id: other
        anchors.bottom: parent.bottom
        width: parent.width
        clearLabel: caption.labels.clear
    }

    Window {
        id: switcher
        transientParent: null
        width: 100
        height: 100
    }

    SignalSpy {
        id: changes
        target: caption
        signalName: "submitted"
    }

    TestCase {
        name: "EditableCaption"
        when: windowShown

        readonly property var field: findChild(caption, "name")

        /**
         * Каждый сценарий начинает с пустого значения и автоматической подписи.
         * Предыдущий запрос не должен удерживать поле в режиме чтения.
         */
        function init() {
            failOnWarning(/.*/)
            caption.saving = false
            caption.finish()
            caption.value = ""
            changes.clear()
        }

        /**
         * Видимая подпись и значение поля могут расходиться. Простое открытие
         * и подтверждение не превращают обновившуюся подпись в ручное имя.
         */
        function test_unchanged() {
            caption.edit()
            compare(field.text, "")
            caption.value = "Новая тема"
            keyClick(Qt.Key_Return)
            compare(changes.count, 0)
            verify(!caption.editing)
            compare(caption.text, "Новая тема")
        }

        /**
         * Отдельное окно имитирует системный переключатель раскладки.
         * После возврата следующий символ заменяет прежнее выделение.
         */
        function test_windowDeactivation() {
            caption.value = "Тема"
            caption.edit()
            field.text = "Новая тема"
            field.select(0, 5)

            try {
                switcher.show()
                switcher.requestActivate()
                tryCompare(caption, "activeFocus", false)
                verify(caption.editing)
            } finally {
                switcher.hide()
                caption.Window.window.requestActivate()
            }

            tryCompare(field, "activeFocus", true)
            compare(field.selectedText, "Новая")
            keyClick(Qt.Key_A)
            compare(field.text, "a тема")
            compare(changes.count, 0)
            keyClick(Qt.Key_Escape)
            verify(!caption.editing)
        }

        /**
         * Перевод фокуса отменяет ввод. Завершение редактирования
         * не должно перехватывать фокус у соседнего поля.
         */
        function test_leave() {
            caption.edit()
            keyClick(Qt.Key_A)
            mouseClick(other)
            verify(other.activeFocus)
            verify(!caption.editing)
            compare(changes.count, 0)
        }

        /**
         * Крестик очищает значение, сохраняя режим правки и фокус.
         * Пустое имя отправляем только после явного подтверждения.
         */
        function test_clear() {
            caption.value = "Моё имя"
            caption.edit()
            tryVerify(() => field.rightPadding > field.leftPadding)
            mouseClick(field, field.width - field.rightPadding / 2, field.height / 2)
            compare(field.text, "")
            verify(field.activeFocus)
            compare(changes.count, 0)
            keyClick(Qt.Key_Return)
            compare(changes.count, 1)
            compare(changes.signalArguments[0][0], "")
        }

        /**
         * При записи нельзя повторно подтвердить имя. После ошибки владелец
         * снимает признак записи, и введённое имя можно исправить и отправить снова.
         */
        function test_retry() {
            caption.value = "Прежняя тема"
            caption.edit()
            field.text = "  Ввод  "
            caption.value = "Обновление"
            keyClick(Qt.Key_Return)
            keyClick(Qt.Key_Return)
            compare(changes.count, 1)
            compare(changes.signalArguments[0][0], "Ввод")
            verify(caption.editing)
            verify(field.readOnly)

            caption.saving = false
            compare(field.text, "  Ввод  ")
            keyClick(Qt.Key_Return)
            compare(changes.count, 2)
        }
    }
}
