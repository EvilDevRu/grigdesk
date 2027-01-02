pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ActionMenu {
    id: menu

    required property var selection
    required property var actions
    required property var patch
    readonly property var session: actions.session
    readonly property var labels: session.labels
    readonly property var git: session.git
    property var scope: null
    readonly property string section: scope?.section || ""
    readonly property bool single: !!scope?.file
    readonly property bool fresh: section === "untracked"
    readonly property bool folder: !!scope?.directory
    readonly property bool busy: session.writing || !scope?.paths.length
    readonly property bool checked: !!scope?.row && selection.selected(scope.row)

    /**
     * Правый щелчок по отмеченному файлу сохраняет набор. Меню папки
     * называет именно папку, независимо от предыдущего выделения.
     */
    function show(item, row = null, point = null, keyboard = false) {
        const useSelection = !row || (row.file && selection.count > 1 && selection.selected(row))

        scope = useSelection ? selection.chosen : selection.target(row)
        if (scope) {
            openAt(item, point, keyboard)
        }
    }

    /**
     * Сначала закрываем меню, чтобы окно подтверждения получило фокус.
     * Снимок пути сохраняется, даже когда действие заменяет модель дерева.
     */
    function choose(action) {
        const target = scope
        close()

        switch (action) {
        case "open":
            session.files.open(target.path)
            break
        case "diff":
            git.viewer.show({path: target.path, group: target.group})
            break
        case "patch":
            patch.show(target)
            break
        case "tree":
            session.surface.showPanel("files")
            session.reveal(target.path)
            break
        case "history":
            git.fileHistory(target.path)
            break
        case "copy":
            session.readers.editorScope.copy(target.path)
            break
        case "toggle":
            selection.toggle(target.row)
            break
        case "index":
            actions.index(target)
            break
        case "collapse":
        case "expand":
            selection.foldAll(action === "collapse")
            break
        default:
            actions.preview(target, action)
        }
    }

    Caption {
        Layout.fillWidth: true
        Layout.margins: Skin.space.md
        text: menu.scope ? (menu.scope.path || menu.scope.title) + "  ·  " + menu.scope.paths.length : ""
        color: Skin.colors.muted
        font.pixelSize: Skin.text.caption
        elide: Text.ElideMiddle
    }
    ActionMenuSeparator {}
    ActionMenuItem {
        objectName: "editor-menu-open"
        visible: menu.single && menu.scope?.file?.status !== "D"
        symbol: "file"
        text: menu.labels.editorOpen
        onClicked: menu.choose("open")
    }
    ActionMenuItem {
        objectName: "editor-menu-review"
        symbol: "split"
        enabled: !menu.busy
        text: menu.single ? menu.labels.editorReview : menu.labels.editorPatch
        onClicked: menu.choose(menu.single ? "diff" : "patch")
    }
    ActionMenuItem {
        objectName: "editor-menu-tree"
        visible: menu.single ? menu.scope?.file?.status !== "D"
            : !!menu.scope?.row?.dir && menu.scope.files.some(file => file.status !== "D")
        symbol: "tree"
        text: menu.labels.editorReveal
        onClicked: menu.choose("tree")
    }
    ActionMenuItem {
        objectName: "editor-menu-index"
        symbol: menu.section === "staged" ? "minus" : "plus"
        text: menu.labels[menu.actions.indexLabel(menu.section)]
        enabled: !menu.busy
        onClicked: menu.choose("index")
    }
    ActionMenuItem {
        objectName: "editor-menu-select"
        visible: !!menu.scope?.row && !!menu.scope?.paths.length
        symbol: menu.checked ? "deselectRow" : "selectRow"
        text: menu.checked ? menu.labels.editorUnselect : menu.labels.editorChoose
        onClicked: menu.choose("toggle")
    }
    ActionMenuSeparator {
        visible: menu.fresh || !!menu.scope?.path
    }
    ActionMenuItem {
        objectName: "editor-menu-shared"
        visible: menu.fresh
        enabled: !menu.busy
        symbol: "file"
        text: menu.labels.editorIgnoreShared
        onClicked: menu.choose("shared")
    }
    ActionMenuItem {
        objectName: "editor-menu-local"
        visible: menu.fresh
        enabled: !menu.busy
        symbol: "laptop"
        text: menu.labels.editorIgnoreLocal
        onClicked: menu.choose("local")
    }
    ActionMenuItem {
        objectName: "editor-menu-history"
        visible: menu.single && !menu.fresh
        symbol: "history"
        text: menu.labels.editorFileLog
        onClicked: menu.choose("history")
    }
    ActionMenuItem {
        objectName: "editor-menu-copy"
        visible: !!menu.scope?.path
        symbol: "copy"
        text: menu.labels.editorScopeCopy
        onClicked: menu.choose("copy")
    }
    ActionMenuItem {
        visible: !!menu.scope?.row && !menu.scope.path
        symbol: "collapse"
        text: menu.labels.editorCollapseAll
        onClicked: menu.choose("collapse")
    }
    ActionMenuItem {
        visible: !!menu.scope?.row && !menu.scope.path
        symbol: "expand"
        text: menu.labels.editorExpandAll
        onClicked: menu.choose("expand")
    }
    ActionMenuSeparator {
        visible: !!menu.scope?.discardable || menu.fresh
    }
    ActionMenuItem {
        objectName: "editor-menu-discard"
        visible: !!menu.scope?.discardable
        enabled: !menu.busy
        destructive: true
        symbol: "undo"
        text: menu.labels.editorDiscardChanges + "…"
        onClicked: menu.choose("discard")
    }
    ActionMenuItem {
        objectName: "editor-menu-clean"
        visible: menu.fresh
        enabled: !menu.busy
        destructive: true
        symbol: "trash"
        text: menu.labels.editorDeleteNew + "…"
        onClicked: menu.choose("clean-new")
    }
    ActionMenuItem {
        objectName: "editor-menu-delete-folder"
        visible: menu.fresh && menu.folder
        enabled: !menu.busy
        destructive: true
        symbol: "trash"
        text: menu.labels.editorDeleteFolder + "…"
        onClicked: menu.choose("delete-new-dir")
    }
}
