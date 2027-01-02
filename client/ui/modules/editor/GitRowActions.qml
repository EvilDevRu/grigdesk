import QtQuick
import "../../components"
import "../../services"
import "../../theme"

Item {
    id: tools

    required property var row
    required property int position
    required property var button
    required property var menu
    required property var list
    readonly property var actions: menu.actions
    readonly property var selection: menu.selection
    readonly property var labels: menu.labels
    readonly property string section: row.section?.kind || ""
    readonly property bool editable: !!section && section !== "commits"
    readonly property string key: row.file ? section + "-" + row.file.path
        : row.dir ? "folder-" + section + "-" + row.path : "group-" + section
    readonly property bool marked: editable && selection.selected(row)
    readonly property real reserve: (buttons.visible ? buttons.width : 0) + Skin.space.xs
    readonly property real buttonSize: Skin.touch ? height : Math.min(height, Skin.space.section)
    property int modifiers: Qt.NoModifier

    /**
     * Обычное нажатие по каталогу сворачивает его. Только выделение
     * использует все вложенные пути, а просмотр всегда получает группу Git.
     */
    function activate() {
        const shift = !!(modifiers & Qt.ShiftModifier)
        const ctrl = !!(modifiers & Qt.ControlModifier)
        modifiers = Qt.NoModifier

        if (editable) {
            list.currentIndex = position
            list.forceActiveFocus()
            if (ctrl || shift || (Skin.touch && selection.count)) {
                selection.toggle(row, shift, ctrl || !shift)
                return
            }
            selection.focus(row)
        }

        if (!row.file) {
            list.toggle(row)
            return
        }

        const git = actions.git
        const args = {path: row.file.path, group: row.group}
        if (section === "commits") {
            args.base = git.detail.range.base
            args.to = git.detail.range.to
        }
        git.viewer.show(args)
    }

    /**
     * Правый щелчок и долгое нажатие показывают одно меню. В истории
     * нет ни одного действия, которое могло бы изменить рабочее дерево.
     */
    function show(point, keyboard = false) {
        if (editable) {
            modifiers = Qt.NoModifier
            menu.show(tools, row, point, keyboard)
        }
    }

    HoverHandler { id: hover }
    MouseArea {
        anchors.fill: parent
        enabled: tools.editable
        onPressed: mouse => {
            tools.modifiers = mouse.modifiers
            mouse.accepted = false
        }
    }
    TapHandler {
        enabled: tools.editable
        acceptedButtons: Qt.RightButton
        onTapped: point => tools.show(point.position)
    }
    Connections {
        target: tools.editable ? tools.button : null
        function onPressAndHold() {
            tools.show(Qt.point(tools.button.pressX, tools.button.pressY))
        }
    }
    Row {
        id: buttons
        visible: tools.editable
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter

        DeskButton {
            objectName: "editor-index-" + tools.key
            height: Math.min(tools.height, Skin.sizes.button)
            width: tools.buttonSize
            enabled: !tools.actions.session.writing && !!(tools.row.file || tools.row.count)
            symbol: tools.section === "staged" ? "minus" : tools.section === "conflicts" ? "check" : "plus"
            description: tools.labels[tools.actions.indexLabel(tools.section)]
                + (tools.row.count ? " · " + tools.row.count : "")
            flatStyle: true
            onClicked: tools.actions.index(tools.selection.target(tools.row))
        }
        DeskButton {
            objectName: "editor-more-" + tools.key
            height: Math.min(tools.height, Skin.sizes.button)
            width: tools.buttonSize
            opacity: Skin.touch || !tools.row.file || hover.hovered || hovered || visualFocus
                || tools.marked || tools.button?.activeFocus ? 1 : 0
            symbol: "more"
            description: tools.labels.editorChangeActions
            flatStyle: true
            onClicked: tools.menu.show(this, tools.row)
        }
    }
}
