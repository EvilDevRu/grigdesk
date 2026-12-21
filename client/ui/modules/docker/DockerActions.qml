pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import "../../components"
import "../../theme"

Popup {
    id: menu
    required property var pane
    property var subject: null
    property var choices: []
    property string target: ""

    parent: pane
    width: Math.min(Skin.sizes.dockerMenu, pane.width - Skin.space.md * 2)
    height: Math.min(pane.height - Skin.space.md * 2, list.contentHeight + padding * 2)
    padding: Skin.space.tool
    focus: true
    modal: true
    closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutside
    background: PopupSurface {}
    Overlay.modal: Rectangle {
        color: Skin.colors.menuShade
    }

    // Держим меню в пределах панели, в том числе в отдельном окне.
    // Данные сохраняем до выбора, не удерживая делегат прокручиваемого списка.
    function showAt(button) {
        const pos = button.mapToItem(pane, button.width, button.height)
        x = Math.max(Skin.space.md, pos.x - width)
        const wanted = choices.length * Skin.sizes.menuItem + padding * 2
        y = pos.y + wanted <= pane.height ? pos.y : Math.max(Skin.space.md, pos.y - button.height - wanted)
        open()
    }

    // Выбор в заголовке относится ко всей группе. Не переносим
    // сюда команды управления одним контейнером, например паузу.
    function project(button, group) {
        target = "projects"
        subject = group
        choices = ["start", "restart", "stop"]
        showAt(button)
    }

    // Удаление запущенного контейнера принудительно не предлагаем.
    // Пауза и завершение разрешены только в подходящем состоянии.
    function container(button, entry) {
        target = "containers"
        subject = entry
        if (entry.state === "running") {
            choices = ["restart", "pause", "stop", "kill"]
        } else if (entry.state === "paused") {
            choices = ["unpause", "kill"]
        } else if (entry.state === "restarting") {
            choices = ["stop", "kill"]
        } else if (pane.fmt.stopped(entry)) {
            choices = ["start", "remove"]
        } else {
            return
        }
        showAt(button)
    }

    contentItem: ListView {
        id: list
        clip: true
        model: menu.choices
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: ScrollBar {}
        delegate: DeskButton {
            required property string modelData
            objectName: "docker-action-" + modelData
            width: list.width
            height: Skin.sizes.menuItem
            flatStyle: true
            alignLeft: true
            text: menu.pane.fmt.commands[modelData]
            symbol: menu.pane.fmt.symbols[modelData]
            ink: ["kill", "remove", "stop"].includes(modelData) ? Skin.colors.warn : Skin.colors.ink
            onClicked: {
                menu.close()
                menu.pane.confirm.ask(menu.target, menu.subject, modelData)
            }
        }
    }
}
