pragma ComponentBehavior: Bound

import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../theme"

FocusScope {
    id: editor

    required property var labels
    required property string value
    property string text: value
    property string placeholderText: labels.rename
    property int pixelSize: Skin.text.label
    property alias actionName: button.objectName
    property alias fieldName: field.objectName
    property bool saving: false

    property bool editing: false
    property string original: ""

    signal submitted(string next)

    // Резервируем место для очистки даже у пустого поля, чтобы галочка
    // оставалась на месте при вводе первого символа и удалении последнего.
    implicitWidth: editing ? Math.max(button.implicitWidth, Skin.sizes.formField)
        + field.leftPadding + Skin.sizes.button + Skin.space.tiny + apply.implicitWidth + row.spacing
        : button.implicitWidth
    implicitHeight: editing ? row.implicitHeight : button.implicitHeight

    /**
     * Подпись может включать подсказку или данные из справочника.
     * Копируем только само значение и сохраняем ввод при фоновых обновлениях.
     */
    function edit() {
        if (!enabled || !visible || editing || saving) {
            return
        }

        field.text = value
        original = field.text.trim()

        editing = true
        field.forceActiveFocus()
        field.selectAll()
    }

    /**
     * Кнопка получает фокус после подтверждения или Escape. При переходе
     * в другое поле оставляем фокус там, куда его перенёс пользователь.
     */
    function finish() {
        if (!editing) {
            return
        }

        editing = false

        if (activeFocus && visible && enabled) {
            button.forceActiveFocus()
        }
    }

    /**
     * Неизменённое имя не отправляем, даже если исходник уже обновился.
     * Владелец завершает правку после записи, при ошибке текст остаётся в поле.
     */
    function submit() {
        if (!editing || !enabled || saving) {
            return
        }

        const next = field.text.trim()

        if (next === original || next === value.trim()) {
            finish()
        } else {
            submitted(next)
        }
    }

    onActiveFocusChanged: {
        // Системный переключатель раскладки может временно деактивировать окно.
        // Отменяем ввод при переходе к другому элементу внутри активного окна.
        if (!activeFocus && Window.active) {
            finish()
        }
    }
    onVisibleChanged: {
        if (!visible) {
            finish()
        }
    }
    Keys.onEscapePressed: event => {
        event.accepted = editing

        if (!saving) {
            finish()
        }
    }

    AbstractButton {
        id: button
        anchors.fill: parent
        visible: !editor.editing
        enabled: !editor.saving
        clip: true
        text: editor.text
        Accessible.name: editor.labels.rename + " · " + text
        ToolTip.visible: visible && hovered
        ToolTip.text: editor.labels.rename
        ToolTip.delay: Skin.motion.hint
        onClicked: editor.edit()
        contentItem: Caption {
            text: button.text
            color: button.hovered || button.visualFocus ? Skin.colors.accent : Skin.colors.ink
            font.pixelSize: editor.pixelSize
            font.weight: Skin.text.strong
        }
    }
    RowLayout {
        id: row
        anchors.fill: parent
        visible: editor.editing
        spacing: Skin.space.xs

        Search {
            id: field
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            searchIcon: false
            placeholderText: editor.placeholderText
            clearLabel: editor.labels.clear
            readOnly: editor.saving
            font.pixelSize: editor.pixelSize
            font.weight: Skin.text.strong
            onCleared: forceActiveFocus()
            onAccepted: editor.submit()
            Keys.onShortcutOverride: event => {
                if (event.key === Qt.Key_Escape) {
                    event.accepted = true
                }
            }
        }
        DeskButton {
            id: apply
            objectName: field.objectName + "-apply"
            symbol: "check"
            description: editor.labels.apply
            flatStyle: true
            ink: Skin.colors.accent
            enabled: !editor.saving
            focusPolicy: Qt.TabFocus
            onClicked: editor.submit()
        }
    }
}
