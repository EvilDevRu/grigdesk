pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Popup {
    id: menu
    required property var pane
    readonly property var labels: pane.labels
    readonly property var input: pane.input
    readonly property var actions: pane.actions
    readonly property var session: pane.session
    readonly property bool range: !!input.selectedText
    readonly property bool writable: pane.writable
    readonly property bool agent: !session.surface.host.context.writing

    parent: pane
    padding: Skin.space.tool
    width: Math.min(pane.width, Skin.sizes.navigatorWidth + Skin.space.section)
    height: Math.min(pane.height, list.contentHeight + padding * 2)
    margins: Skin.space.sm
    focus: true
    background: PopupSurface { radius: Skin.radius.menu }

    /**
     * Правый щелчок сохраняет существующее выделение. При отсутствии выделения
     * для действия над строкой используем позицию указателя в документе.
     */
    function showAt(point) {
        if (!range) {
            input.cursorPosition = input.positionAt(point.x, point.y)
        }
        const position = input.mapToItem(pane, point.x, point.y)
        x = Math.max(0, Math.min(position.x, pane.width - width))
        y = Math.max(0, Math.min(position.y, pane.height - height))
        list.positionViewAtBeginning()
        open()
    }

    /**
     * Кнопка в строке пути открывает то же меню без перемещения курсора.
     * Начальный набор команд остаётся видимым и на коротком экране.
     */
    function showButton() {
        x = pane.width - width - Skin.space.md
        y = Skin.sizes.bar
        list.positionViewAtBeginning()
        open()
    }

    contentItem: ListView {
        id: list
        clip: true
        ScrollBar.vertical: ScrollBar {}
        model: [
            ["editorAssist", "spark", menu.agent, () => menu.actions.assist("")],
            ["editorExplain", "chat", menu.agent, () => menu.actions.assist("editorExplain")],
            ["editorRefactor", "edit", menu.agent, () => menu.actions.assist("editorRefactor")],
            ["editorTest", "check", menu.agent, () => menu.actions.assist("editorTest")],
            ["editorDefinition", "right", true, () => menu.actions.navigate(false), Commands.definition],
            ["editorUsages", "search", true, () => menu.actions.navigate(true), Commands.usages],
            ["editorReview", "split", true, () => menu.session.git.reviewPath(menu.pane.path)],
            ["editorBlame", "context", !menu.pane.dirty, () => menu.pane.toggleBlame()],
            ["editorFileLog", "history", true, () => menu.session.git.fileHistory(menu.pane.path)],
            ["editorSaveAll", "save", menu.session.files.dirty && !menu.session.writing,
                () => menu.session.files.saveAll(), Commands.saveAll],
            ["editorCompletion", "code", menu.writable, () => menu.actions.complete(), Commands.complete],
            ["editorDuplicate", "plus", menu.writable, () => menu.actions.next(), Commands.multiCursor],
            ["editorComment", "code", menu.writable, () => menu.actions.comment(), Commands.toggleComment],
            ["editorUndo", "back", menu.input.canUndo, () => menu.input.undo(), Commands.undo],
            ["editorRedo", "right", menu.input.canRedo, () => menu.input.redo(), Commands.redo],
            ["copy", "copy", menu.range, () => menu.input.copy()],
            ["editorCut", "edit", menu.range && menu.writable, () => menu.input.cut()],
            ["editorPaste", "clip", menu.input.canPaste && menu.writable, () => menu.input.paste()],
            ["editorSelect", "file", true, () => menu.input.selectAll()]
        ]
        delegate: DeskButton {
            required property var modelData
            objectName: "editor-action-" + modelData[0]
            text: menu.labels[modelData[0]]
            symbol: modelData[1]
            enabled: modelData[2]
            flatStyle: true
            alignLeft: true
            width: list.width
            rightPadding: detail.implicitWidth + Skin.space.lg
            onClicked: {
                const run = modelData[3]
                menu.close()
                menu.pane.takeFocus()
                run()
            }
            Caption {
                id: detail
                anchors.right: parent.right
                anchors.rightMargin: Skin.space.md
                anchors.verticalCenter: parent.verticalCenter
                text: parent.modelData[4] || ""
                font.pixelSize: Skin.text.meta
                color: Skin.colors.muted
            }
        }
    }
}
