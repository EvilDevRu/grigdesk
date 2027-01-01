pragma Singleton
import QtQuick

QtObject {
    readonly property var back: ["Alt+Left", "Back"]
    readonly property string help: "F1"
    readonly property string cancelKey: "Esc"
    readonly property string copyText: Qt.platform.os === "osx" ? "⌘C" : "Ctrl+C"
    property var bindings: ({})
    readonly property var alternatives: ({
        keyNew: ["Ctrl+N", "Ctrl+Shift+N"],
        keySettings: ["Ctrl+,", "Alt+,"],
        keyFocus: ["Ctrl+Shift+F", "Alt+F"],
        keySave: ["Ctrl+S", "Alt+S"],
        keyFile: ["Ctrl+P", "Ctrl+E"],
        keyProject: ["Ctrl+Shift+F", "Ctrl+Alt+F"]
    })
    readonly property string focusMode: shortcut("keyFocus")
    readonly property string settings: shortcut("keySettings")
    readonly property string newChat: shortcut("keyNew")
    readonly property var find: [StandardKey.Find]
    readonly property string saveFile: shortcut("keySave")
    readonly property string quickFile: shortcut("keyFile")
    readonly property string replaceText: "Ctrl+H"
    readonly property string closeFile: "Ctrl+W"
    readonly property string goToLine: "Ctrl+G"
    readonly property string projectSearch: shortcut("keyProject")
    readonly property string definition: "F12"
    readonly property string usages: "Shift+F12"
    // F7 занят переходом по изменениям в редакторе. В пристыкованной панели оба
    // Shortcut живут в одном окне, и Qt при совпадении не запускает ни один.
    readonly property string dbValue: "F4"
    readonly property string nextChange: "F7"
    readonly property string previousChange: "Shift+F7"
    readonly property string gitPanel: "Alt+9"
    readonly property string treePanel: "Alt+1"
    readonly property string splitEditor: "Ctrl+Alt+V"
    readonly property string newFile: "Ctrl+Alt+N"
    readonly property string nextTab: "Ctrl+Tab"
    readonly property string previousTab: "Ctrl+Shift+Tab"
    readonly property string closeTab: "Ctrl+F4"
    readonly property string nextMatch: "F3"
    readonly property string previousMatch: "Shift+F3"
    readonly property string saveAll: "Ctrl+Shift+S"
    readonly property string complete: "Ctrl+Space"
    readonly property string multiCursor: "Ctrl+D"
    readonly property string toggleComment: "Ctrl+/"
    readonly property string undo: "Ctrl+Z"
    readonly property string redo: "Ctrl+Shift+Z"
    readonly property var tools: ["editor", "shelf", "terminal", "ssh", "db", "docker"]
    readonly property string toolPrefix: "Ctrl+Shift+"
    readonly property var entries: [
        "newChat", "find", "settings", "newLine", "send", "navKeys", "focusMode"
    ]

    function shortcut(key) {
        return alternatives[key][bindings[key]] || alternatives[key][0]
    }

    function contextMenu(event) {
        return event.key === Qt.Key_Menu
            || (event.key === Qt.Key_F10 && event.modifiers === Qt.ShiftModifier)
    }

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
