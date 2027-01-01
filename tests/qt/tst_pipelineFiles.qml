pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/components" as Ui
import "../../client/ui/modules/pipeline" as Pipeline

Item {
    id: screen
    width: 390
    height: 560

    QtObject {
        id: profile
        property bool pipelineTree: false
    }

    Ui.GitFileGroup {
        id: group
        byRepo: true
        tree: profile.pipelineTree
        files: []
    }

    Component {
        id: comparison
        ListView {
            id: lines
            width: screen.width
            height: screen.height
            reuseItems: true
            readonly property Ui.ListAnchor readingPosition: Ui.ListAnchor {
                view: lines
            }
            delegate: Item {
                required property int index
                width: lines.width
                height: index % 4 === 0 ? 44 : 22
            }
        }
    }

    Component {
        id: files
        Pipeline.RunFiles {
            property var snapshot: ({add: 48, del: 12})
            width: screen.width
            height: screen.height
            selectedPath: ""
            onPicked: path => selectedPath = path
            pane: ({
                fileGroup: group,
                feed: {
                    desk: {profile},
                    diff: snapshot
                },
                labels: {
                    editorFiles: "Файлы",
                    repo: "Репозиторий",
                    editorLineTotals: "Добавлено строк — {added}, удалено — {removed}",
                    editorShowList: "Показать файлы списком",
                    editorShowTree: "Показать файлы деревом",
                    pipeFileList: "Список",
                    pipeFileTree: "Дерево"
                }
            })
        }
    }

    TestCase {
        name: "PipelineFiles"
        when: windowShown

        // В сравнении число строк виртуальное, отдельные строки переносятся.
        // Проверяем добавление, сокращение и исчезновение читаемого фрагмента.
        function test_lineCount() {
            const lines = createTemporaryObject(comparison, screen)
            lines.readingPosition.resize(140)
            lines.positionViewAtIndex(75, ListView.Beginning)
            lines.contentY += 7
            waitForRendering(lines)
            for (const count of [145, 128]) {
                lines.readingPosition.resize(count)
                waitForRendering(lines)
                compare(lines.indexAt(0, lines.contentY), 75)
                fuzzyCompare(lines.contentY - lines.itemAtIndex(75).y, 7, 1)
            }
            lines.readingPosition.resize(55)
            tryVerify(() => lines.atYEnd)
            lines.readingPosition.resize(0)
            compare(lines.count, 0)
        }

        function change(repo, path) {
            return {
                repo,
                path,
                add: 12,
                del: 3
            }
        }

        // Одинаковый путь в двух репозиториях и файл в корне должны
        // выбирать разные сравнения, в том числе после сортировки папок.
        function init() {
            failOnWarning(/.*/)
            profile.pipelineTree = false
            group.folded = new Set()
            group.files = [
                change("web", "src/ui/Item.qml"),
                change("app", "README.md"),
                change("app", "src/ui/Item.qml"),
                change("app", "src/ui/Menu.qml")
            ]
        }

        // Если путь встречается в двух записях, появление и удаление
        // повтора не должно задвоить соседний файл или оставить старый счётчик.
        function test_repeatedPath() {
            const view = createTemporaryObject(files, screen)
            const list = findChild(view, "pipeline-file-rows")
            const original = group.files
            const extra = Object.assign({}, original[0], {add: 37})
            tryVerify(() => !!list.itemAtIndex(1))
            const next = list.itemAtIndex(1)

            group.files = [original[0], extra].concat(original.slice(1))
            waitForRendering(list)
            compare(list.count, original.length + 1)
            compare(list.itemAtIndex(1).rowData.file.add, 37)
            compare(list.itemAtIndex(2), next)

            group.files = original
            waitForRendering(list)
            compare(list.count, original.length)
            compare(list.itemAtIndex(0).rowData.file.add, 12)
            compare(list.itemAtIndex(1), next)
        }

        // Переключение меняет порядок строк. В обоих видах сравниваем
        // файл из выбранного репозитория и видим его выделение.
        function test_treeAndList() {
            const view = createTemporaryObject(files, screen)
            const list = findChild(view, "pipeline-file-rows")
            tryCompare(list, "count", 4)
            tryVerify(() => !!findChild(view, "pipeline-file-0"))
            mouseClick(findChild(view, "pipeline-file-0"))
            compare(view.selectedPath, "web/src/ui/Item.qml")
            mouseClick(findChild(view, "pipeline-file-tree"))
            tryCompare(list, "count", 10)
            compare(group.rows[0].path, "app")
            compare(group.rows[0].count, 3)
            compare(group.rows[2].count, 2)
            compare(group.rows[3].depth, 3)
            compare(group.rows[3].file, group.files[2])
            compare(group.rows[5].file.path, "README.md")
            compare(group.rows[6].path, "web")
            verify(findChild(view, "pipeline-folder-app").repository)
            verify(!findChild(view, "pipeline-folder-app/src").repository)
            verify(findChild(view, "pipeline-file-web/src/ui/Item.qml").selected)
            verify(!findChild(view, "pipeline-file-app/src/ui/Item.qml").selected)
            mouseClick(findChild(view, "pipeline-file-app/src/ui/Item.qml"))
            compare(view.selectedPath, "app/src/ui/Item.qml")
            mouseClick(findChild(view, "pipeline-file-list"))
            tryCompare(list, "count", 4)
            verify(findChild(view, "pipeline-file-2").selected)
        }

        // В узкой панели длинные итоги занимают две строки. После
        // расширения окна они снова выстраиваются в одну строку.
        function test_narrowTotals() {
            const view = createTemporaryObject(files, screen, {
                width: 294,
                snapshot: {add: 12345678, del: 23456789}
            })
            const totals = findChild(view, "pipeline-file-totals")
            const tree = findChild(view, "pipeline-file-tree")
            tryCompare(totals, "columns", 1)
            tryVerify(() => totals.mapToItem(view, 0, 0).x >= tree.x + tree.width)
            verify(totals.mapToItem(view, totals.width, 0).x <= view.width)
            view.width = 390
            tryCompare(totals, "columns", 2)
        }

        // Родительская ветвь не раскрывает дочерние папки. Новый снимок
        // обновляет счётчик, сохраняя выбор и состояние остальных ветвей.
        function test_foldAndRefresh() {
            profile.pipelineTree = true
            const view = createTemporaryObject(files, screen, {selectedPath: "app/src/ui/Item.qml"})
            const list = findChild(view, "pipeline-file-rows")
            tryCompare(list, "count", 10)
            tryVerify(() => !!findChild(view, "pipeline-folder-app/src/ui"))
            mouseClick(findChild(view, "pipeline-folder-app/src/ui"))
            tryCompare(list, "count", 8)
            compare(view.selectedPath, "app/src/ui/Item.qml")
            mouseClick(findChild(view, "pipeline-folder-app"))
            tryCompare(list, "count", 5)
            verify(findChild(view, "pipeline-file-web/src/ui/Item.qml"))
            group.files = [change("app", "src/ui/Panel.qml"), ...group.files]
            tryCompare(list, "count", 5)
            tryVerify(() => findChild(view, "pipeline-folder-app")?.mark === "4")
            mouseClick(findChild(view, "pipeline-folder-app"))
            tryCompare(list, "count", 8)
            compare(findChild(view, "pipeline-folder-app/src/ui").mark, "3")
            mouseClick(findChild(view, "pipeline-file-list"))
            verify(findChild(view, "pipeline-file-3").selected)
            mouseClick(findChild(view, "pipeline-file-tree"))
            tryCompare(list, "count", 8)
            mouseClick(findChild(view, "pipeline-folder-app/src/ui"))
            tryCompare(list, "count", 11)
            verify(findChild(view, "pipeline-file-app/src/ui/Item.qml").selected)
        }

        // Стрелки работают с курсором, а не с открытым файлом. Enter
        // на папке меняет её состояние, на файле открывает сравнение.
        function test_keyboard() {
            profile.pipelineTree = true
            const view = createTemporaryObject(files, screen)
            const list = findChild(view, "pipeline-file-rows")
            tryCompare(list, "count", 10)
            tryCompare(list, "currentIndex", 0)
            list.forceActiveFocus(Qt.TabFocusReason)
            keyClick(Qt.Key_Right)
            compare(list.currentIndex, 1)
            keyClick(Qt.Key_Left)
            tryCompare(list, "count", 7)
            compare(list.currentIndex, 1)
            keyClick(Qt.Key_Return)
            tryCompare(list, "count", 10)
            keyClick(Qt.Key_Down)
            keyClick(Qt.Key_Right)
            compare(list.currentIndex, 3)
            compare(view.selectedPath, "")
            keyClick(Qt.Key_Return)
            compare(view.selectedPath, "app/src/ui/Item.qml")
            keyClick(Qt.Key_Left)
            compare(list.currentIndex, 2)
            keyClick(Qt.Key_Space)
            tryCompare(list, "count", 8)
            compare(view.selectedPath, "app/src/ui/Item.qml")
        }

        // Просмотр сравнения не должен перетягивать список за собой,
        // если человек прокрутил его и читает имена совсем других файлов.
        function test_readingAwayFromSelection() {
            const changes = Array.from({length: 130}, (_, i) => change("app", "src/" + i + ".qml"))
            group.files = changes
            const view = createTemporaryObject(files, screen, {selectedPath: "app/src/2.qml"})
            const list = findChild(view, "pipeline-file-rows")
            tryCompare(list, "currentIndex", 2)
            list.positionViewAtIndex(60, ListView.Beginning)
            waitForRendering(list)
            const row = list.itemAtIndex(60)
            const offset = list.contentY - row.y
            const positions = []
            list.contentYChanged.connect(() => positions.push(list.contentY))

            group.files = [change("web", "a.qml")].concat(changes)
            waitForRendering(list)
            compare(list.itemAtIndex(61), row)
            fuzzyCompare(list.contentY - row.y, offset, 1)
            compare(list.currentIndex, 3)
            compare(view.selectedPath, "app/src/2.qml")
            verify(!positions.includes(0))
        }

        // При смене вида и обновлении снимка сохраняем выбранную строку в окне.
        // Сворачивание у конца списка оставляет на месте нажатую папку.
        function test_longList() {
            const changes = []
            for (let i = 0; i < 140; i++) {
                changes.push(change("app", "src/File" + i + ".qml"))
            }
            changes.push(change("web", "src/Last.qml"))
            group.files = changes
            const selected = "web/src/Last.qml"
            const view = createTemporaryObject(files, screen, {selectedPath: selected})
            const list = findChild(view, "pipeline-file-rows")
            const inside = name => {
                const row = findChild(view, name)
                if (!row) {
                    return false
                }

                const top = row.mapToItem(list, 0, 0).y
                return top >= 0 && top + row.height <= list.height
            }

            tryVerify(() => inside("pipeline-file-140"))
            compare(list.currentIndex, 140)
            mouseClick(findChild(view, "pipeline-file-tree"))
            tryVerify(() => inside("pipeline-file-" + selected))
            compare(list.currentIndex, list.count - 1)
            group.files = [change("app", "more/New.qml"), ...changes]
            tryCompare(list, "count", 147)
            tryCompare(list, "currentIndex", 146)
            tryVerify(() => inside("pipeline-file-" + selected))
            mouseClick(findChild(view, "pipeline-folder-web/src"))
            tryCompare(list, "count", 146)
            tryVerify(() => inside("pipeline-folder-web/src"))
            mouseClick(findChild(view, "pipeline-folder-web/src"))
            tryVerify(() => inside("pipeline-folder-web/src"))
            mouseClick(findChild(view, "pipeline-file-list"))
            tryVerify(() => inside("pipeline-file-141"))
            compare(view.selectedPath, selected)
        }
    }
}
