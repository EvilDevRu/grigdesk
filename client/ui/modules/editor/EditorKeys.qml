pragma ComponentBehavior: Bound
import QtQuick
import "../../services"

Instantiator {
    id: keys
    required property var surface
    readonly property var files: surface.files
    readonly property var git: surface.git
    readonly property var pane: files.current
    readonly property bool editing: !!pane && !git.review

    /**
     * Клавиши редактора не забирают поиск из чата или меню. При смене
     * рабочего раздела слот остаётся жить, а комбинации выключаются.
     */
    function run(action) {
        switch (action) {
        case "saveFile":
            files.save(pane)
            break
        case "saveAll":
            files.saveAll()
            break
        case "quickFile":
            surface.openPicker()
            break
        case "newFile":
            surface.openPicker(true)
            break
        case "projectSearch":
            surface.search(pane?.input.selectedText || "")
            break
        case "treePanel":
            surface.showPanel("files")
            break
        case "gitPanel":
            surface.showPanel("git")
            break
        case "closeTab":
        case "closeFile":
            if (git.review) {
                git.endReview()
            } else {
                files.close(pane)
            }
            break
        case "splitEditor":
            if (surface.width >= surface.splitLimit) {
                surface.navigation = false
                files.splitView()
            }
            break
        case "definition":
        case "usages":
            pane.actions.navigate(action === "usages")
            break
        case "nextTab":
        case "previousTab":
            const index = files.tabs.indexOf(pane) + (action === "nextTab" ? 1 : -1)
            const size = files.tabs.length
            if (size) {
                files.activate(files.tabs[(index + size) % size])
            }
            break
        case "nextChange":
        case "previousChange":
            git.move(action === "nextChange" ? 1 : -1)
            break
        case "previousMatch":
        case "nextMatch":
            pane.finder.locate(action === "previousMatch")
            break
        default:
            pane.finder.show(action === "find" ? "find" : action === "replaceText" ? "replace" : "line")
        }
    }

    readonly property var general: [
        "quickFile", "newFile", "projectSearch", "treePanel", "gitPanel", "saveAll",
        "nextChange", "previousChange", "closeFile", "closeTab", "nextTab", "previousTab"
    ]
    model: general.concat([
        "find", "saveFile", "replaceText", "goToLine", "splitEditor", "definition", "usages",
        "previousMatch", "nextMatch"
    ])
    delegate: Shortcut {
        required property string modelData
        sequences: modelData === "find" ? Commands.find : [Commands[modelData]]
        enabled: keys.surface.shortcuts && keys.surface.session.ready
            && (keys.editing || keys.general.includes(modelData))
        onActivated: keys.run(modelData)
    }
}
