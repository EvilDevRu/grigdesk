pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: view
    objectName: "pipeline-files"

    required property var pane
    required property string selectedPath
    readonly property var labels: pane.labels
    readonly property var group: pane.fileGroup
    readonly property var diff: pane.feed.diff
    signal picked(string path)

    spacing: 0

    function reveal() {
        if (visible && selectedPath) {
            paths.revealFile(row => group.pathFor(row.file) === selectedPath, group.rows)
        }
    }

    function changeView(tree) {
        if (tree !== group.tree) {
            pane.feed.desk.profile.pipelineTree = tree
            Qt.callLater(view.reveal)
        }
    }

    onVisibleChanged: Qt.callLater(reveal)
    Component.onCompleted: Qt.callLater(reveal)

    component ModeButton: DeskButton {
        required property bool tree
        Layout.minimumWidth: implicitHeight
        objectName: tree ? "pipeline-file-tree" : "pipeline-file-list"
        flatStyle: true
        symbol: tree ? "tree" : "changes"
        text: tree ? view.labels.pipeFileTree : view.labels.pipeFileList
        description: tree ? view.labels.editorShowTree : view.labels.editorShowList
        selected: view.group.tree === tree
        Accessible.checkable: true
        Accessible.checked: selected
        onClicked: view.changeView(tree)
    }

    RowLayout {
        Layout.fillWidth: true
        Layout.margins: Skin.space.md
        spacing: Skin.space.xs

        ModeButton {
            tree: false
        }
        ModeButton {
            tree: true
        }
        Item {
            id: space
            Layout.fillWidth: true
            Layout.minimumWidth: Math.max(added.implicitWidth, removed.implicitWidth)
            Layout.rightMargin: Skin.space.md
            implicitHeight: totals.implicitHeight
            Grid {
                id: totals
                objectName: "pipeline-file-totals"
                anchors.right: parent.right
                columnSpacing: Skin.space.md
                horizontalItemAlignment: Grid.AlignRight
                columns: added.implicitWidth + removed.implicitWidth + columnSpacing <= space.width ? 2 : 1
                Caption {
                    id: added
                    text: "+" + (view.diff?.add || 0)
                    font.pixelSize: Skin.text.caption
                    color: view.diff?.add ? Skin.colors.ok : Skin.colors.muted
                }
                Caption {
                    id: removed
                    text: "−" + (view.diff?.del || 0)
                    font.pixelSize: Skin.text.caption
                    color: view.diff?.del ? Skin.colors.warn : Skin.colors.muted
                }
            }
        }
    }
    Separator {
        Layout.fillWidth: true
    }
    GitFileList {
        id: paths
        objectName: "pipeline-file-rows"
        Layout.fillHeight: true
        Layout.fillWidth: true
        Layout.minimumHeight: 0
        Layout.leftMargin: Skin.space.lg
        Layout.rightMargin: Skin.space.lg
        Layout.topMargin: Skin.space.xs
        Layout.bottomMargin: Skin.space.md
        // Содержимое файлов и блоки сравнения остаются в одном экземпляре
        // в группе. В дереве нужны только путь, отступ и счётчики.
        readonly property var group: view.group
        model: SnapshotModel {
            view: paths
            rows: paths.group.rows.map(row => row.dir ? row : ({
                depth: row.depth,
                file: {
                    repo: row.file.repo,
                    path: row.file.path,
                    add: row.file.add,
                    del: row.file.del
                }
            }))
            keyFor: row => row.dir ? "dir:" + row.path : "file:" + paths.group.pathFor(row.file)
        }
        activeFocusOnTab: true
        Accessible.name: view.labels.editorFiles
        Accessible.role: view.group.tree ? Accessible.Tree : Accessible.List

        // Раскрытие меняет только строки ниже папки. Оставляем на ней
        // курсор клавиатуры, не меняя выбранный для сравнения файл.
        function activate(index) {
            const row = group.rows[index]
            if (!row) {
                return
            }

            if (row.dir) {
                toggle(row)
                currentIndex = index
            } else {
                currentIndex = index
                view.picked(view.group.pathFor(row.file))
            }
        }

        // Влево закрывает ветвь или переводит фокус к родителю.
        // Вправо раскрывает папку либо переходит к её первой строке.
        function navigate(right) {
            const row = group.rows[currentIndex]
            if (!view.group.tree || !row) {
                return
            }

            if (row.dir && row.open !== right) {
                activate(currentIndex)
            } else if (right && row.dir) {
                incrementCurrentIndex()
            } else if (!right && row.depth) {
                let index = currentIndex - 1
                while (index > 0 && group.rows[index].depth >= row.depth) {
                    index--
                }
                currentIndex = index
            }
        }

        Keys.onLeftPressed: navigate(false)
        Keys.onRightPressed: navigate(true)
        Keys.onReturnPressed: activate(currentIndex)
        Keys.onEnterPressed: activate(currentIndex)

        delegate: Loader {
            id: row
            required property var rowData
            required property int index
            readonly property real indent: Math.min(rowData.depth * Skin.space.xl, width / 4)
            width: paths.width
            sourceComponent: rowData.dir ? folder : change

            Component {
                id: folder
                FileTreeRow {
                    entry: row.rowData
                    objectName: "pipeline-folder-" + entry.path
                    indent: row.indent
                    mark: String(entry.count)
                    repository: entry.depth === 0
                    focus: true
                    Accessible.role: Accessible.TreeItem
                    Accessible.name: repository ? view.labels.repo + " " + entry.name : entry.path
                    Accessible.checkable: true
                    Accessible.checked: entry.open
                    Accessible.description: view.labels.editorFiles + " " + mark
                    onClicked: paths.activate(row.index)
                }
            }
            Component {
                id: change
                FileDelta {
                    entry: row.rowData.file
                    readonly property string key: view.group.pathFor(entry)
                    objectName: "pipeline-file-" + (tree ? key : row.index)
                    showRepo: true
                    selected: key === view.selectedPath
                    tree: view.group.tree
                    indent: row.indent
                    focus: true
                    Accessible.role: tree ? Accessible.TreeItem : Accessible.ListItem
                    Accessible.selectable: true
                    Accessible.selected: selected
                    Accessible.description: view.labels.editorLineTotals
                        .replace("{added}", entry.add).replace("{removed}", entry.del)
                    onClicked: paths.activate(row.index)
                }
            }
        }
    }
}
