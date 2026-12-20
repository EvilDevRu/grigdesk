pragma Singleton
import QtQuick

QtObject {
    readonly property var back: ["Alt+Left", "Back"]
    readonly property string cancelKey: "Esc"
    readonly property string focusMode: "Ctrl+Shift+F"
    readonly property string settings: "Ctrl+,"
    readonly property string newChat: "Ctrl+N"
    readonly property var find: [StandardKey.Find]
    readonly property var tools: ["code", "shelf", "terminal", "ssh", "db", "docker"]
    readonly property string toolPrefix: "Ctrl+Shift+"
    readonly property var entries: [
        "newChat", "find", "settings", "newLine", "send", "navKeys", "focusMode"
    ]

    function tool(id) {
        const index = tools.indexOf(id)
        return index < 0 ? "" : toolPrefix + (index + 1)
    }

    function toolList(labels) {
        return tools.map((id, i) => (i + 1) + " — " + labels[id]).join(", ")
    }

    function send(ctrl) {
        return ctrl ? "Ctrl + Enter" : "Enter"
    }

    /**
     * Метод вызывается только для Enter. Незавершённый составной ввод
     * и явный перенос строки остаются у редактора при любом профиле.
     */
    function submits(modifiers, composing, ctrl) {
        return !composing && !(modifiers & Qt.ShiftModifier)
            && !!(modifiers & Qt.ControlModifier) === ctrl
    }

    /**
     * Клавиши панели выводим в порядке назначения, независимо от порядка
     * кнопок в меню. Поиск использует системную команду Qt.
     */
    function display(action, ctrl) {
        const names = {
            newChat: newChat,
            find: "Ctrl+F",
            settings: settings,
            newLine: "Shift+Enter",
            send: send(ctrl),
            navKeys: toolPrefix + "1…" + tools.length,
            focusMode: focusMode
        }
        return names[action].split("+").map(part => part.trim()).join(" + ")
    }
}
