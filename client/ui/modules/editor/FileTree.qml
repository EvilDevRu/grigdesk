pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

ColumnLayout {
    id: tree
    required property var session
    readonly property var labels: session.labels
    property var directories: new Map()
    property var expanded: new Set()
    property var rows: []
    property string target: ""
    property string selected: ""
    property string loading: ""
    property var pending: []
    spacing: 0

    /**
     * Данные каталога читаются только при раскрытии. Список на экране
     * плоский, повторное раскрытие сохраняет дочерние ветви и прокрутку.
     */
    function flatten(dir, depth, list) {
        for (const entry of directories.get(dir) || []) {
            const path = (dir ? dir + "/" : "") + entry.name
            const open = entry.dir && expanded.has(path)
            list.push({path, name: entry.name, dir: entry.dir, open, depth})
            if (open) {
                flatten(path, depth + 1, list)
            }
        }
    }

    /**
     * После перестроения плоского списка сохраняем текущую прокрутку.
     * Только явно запрошенный путь требует перехода к строке.
     */
    function render() {
        const list = []
        flatten("", 0, list)
        rows = list
        if (target) {
            const index = list.findIndex(row => row.path === target)
            if (index >= 0) {
                view.positionViewAtIndex(index, ListView.Contain)
                target = ""
            }
        }
    }

    /**
     * Несколько быстрых раскрытий используют одну очередь. Чтение родителей
     * выполняется перед детьми, смена рабочей копии сбрасывает всю очередь.
     */
    function enqueue(path) {
        if (!directories.has(path) && !pending.includes(path) && (!session.folder.busy || loading !== path)) {
            pending.push(path)
        }
        advance()
    }

    /**
     * В работе остаётся один каталог. При отказе снимаем признак раскрытия
     * этой папки и продолжаем чтение остальных выбранных пользователем путей.
     */
    function advance() {
        if (!pending.length || session.folder.busy || !session.ready) {
            return
        }
        const path = pending.shift()
        loading = path
        session.request(session.folder, "ls", {path}, data => {
            directories.set(path, data)
            loading = ""
            render()
            advance()
        }, reason => {
            expanded.delete(path)
            loading = ""
            render()
            session.fail(reason)
            advance()
        })
    }

    /**
     * Выбор каталога меняет точку создания нового файла. Выбор документа
     * сохраняет его родительскую папку и передаёт путь менеджеру вкладок.
     */
    function toggle(row) {
        selected = row.dir ? row.path : row.path.split("/").slice(0, -1).join("/")
        if (!row.dir) {
            session.files.open(row.path)
            return
        }
        if (expanded.has(row.path)) {
            expanded.delete(row.path)
        } else {
            expanded.add(row.path)
            enqueue(row.path)
        }
        render()
    }

    /**
     * Для пути из поиска или истории раскрываем всю цепочку предков.
     * Пройдя по загруженной части, ставим оставшиеся папки в очередь.
     */
    function reveal(path) {
        target = path
        const parts = path.split("/")
        parts.pop()
        selected = parts.join("/")
        let parent = ""
        for (const part of parts) {
            parent = (parent ? parent + "/" : "") + part
            expanded.add(parent)
            enqueue(parent)
        }
        render()
    }

    Connections {
        target: tree.session

        /**
         * Содержимое каталогов принадлежит конкретной рабочей копии. Даже если
         * имена файлов совпадут, прежние выделение и раскрытия должны исчезнуть.
         */
        function onReset() {
            tree.pending = []
            tree.expanded.clear()
            tree.directories.clear()
            tree.selected = ""
            tree.target = ""
            tree.rows = []
        }

        /**
         * Явное обновление перечитывает только корень и раскрытые папки.
         * Свернутые ветви снова загрузятся по запросу.
         */
        function onRefresh() {
            tree.session.folder.reset()
            tree.pending = []
            tree.directories.clear()
            tree.enqueue("")
            for (const path of tree.expanded) {
                tree.enqueue(path)
            }
        }
        function onReveal(path) {
            tree.reveal(path)
        }
    }
    RowLayout {
        Layout.fillWidth: true
        Layout.leftMargin: Skin.space.xl
        Layout.rightMargin: Skin.space.md
        Layout.preferredHeight: Skin.sizes.bar
        spacing: Skin.space.xs
        Caption {
            Layout.fillWidth: true
            text: tree.session.repo
            font.weight: Skin.text.strong
            font.pixelSize: Skin.text.label
        }
        DeskButton {
            objectName: "editor-create"
            symbol: "plus"
            flatStyle: true
            description: tree.labels.editorCreate + "  " + Commands.newFile
            enabled: !tree.session.writing
            onClicked: tree.session.surface.openPicker(true, tree.selected ? tree.selected + "/" : "")
        }
        DeskButton {
            objectName: "editor-collapse"
            symbol: "collapse"
            flatStyle: true
            description: tree.labels.collapse
            onClicked: {
                tree.expanded.clear()
                tree.selected = ""
                tree.target = ""
                tree.render()
            }
        }
        DeskButton {
            symbol: "search"
            flatStyle: true
            description: tree.labels.editorQuick + "  " + Commands.quickFile
            onClicked: tree.session.surface.openPicker()
        }
    }
    ListView {
        id: view
        objectName: "editor-tree"
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.leftMargin: Skin.space.sm
        Layout.rightMargin: Skin.space.sm
        clip: true
        model: tree.rows
        ScrollBar.vertical: ScrollBar {}
        StateMessage {
            anchors.centerIn: parent
            width: parent.width - Skin.space.lg
            labels: tree.labels
            visible: view.count === 0
            busy: tree.session.folder.busy
        }
        delegate: ItemDelegate {
            id: item
            required property var modelData
            readonly property var entry: modelData
            readonly property string mark: tree.session.git.mark(entry.path)
            readonly property bool chosen: tree.session.files.current?.path === entry.path
            readonly property color ink: chosen ? Skin.colors.accent
                : mark === "M" ? Skin.colors.accents[1] : mark ? Skin.colors.ok : Skin.colors.soft
            objectName: "editor-node-" + entry.path
            implicitWidth: view.width
            height: Skin.sizes.fileRow
            leftPadding: Skin.space.xs + Math.min(entry.depth * Skin.space.xl, view.width / 2)
            rightPadding: Skin.space.md
            topPadding: 0
            bottomPadding: 0
            Accessible.name: entry.path
            ToolTip.visible: hovered
            ToolTip.text: Format.tooltip(entry.path)
            ToolTip.delay: Skin.motion.hint
            background: ActionSurface {
                control: item
                selected: item.chosen
            }
            onClicked: tree.toggle(entry)
            contentItem: RowLayout {
                spacing: Skin.space.sm
                Glyph {
                    name: item.entry.open ? "arrow" : "right"
                    size: Skin.sizes.iconArrow
                    opacity: item.entry.dir ? 1 : 0
                    ink: Skin.colors.muted
                }
                Glyph {
                    visible: item.entry.dir
                    Layout.preferredWidth: Skin.space.section
                    name: item.entry.open ? "opened" : "folder"
                    size: Skin.sizes.iconSmall
                    ink: Skin.colors.muted
                }
                FileBadge {
                    visible: !item.entry.dir
                    path: item.entry.path
                }
                Caption {
                    Layout.fillWidth: true
                    font.weight: item.chosen ? Skin.text.strong : Skin.text.regular
                    text: item.entry.name
                    color: item.ink
                }
                Caption {
                    text: item.entry.dir && tree.loading === item.entry.path ? "…" : item.mark
                    visible: !!text
                    font.pixelSize: Skin.text.meta
                    color: item.mark === "M" ? Skin.colors.accents[1] : Skin.colors.ok
                    font.weight: Skin.text.strong
                }
            }
        }
    }
}
