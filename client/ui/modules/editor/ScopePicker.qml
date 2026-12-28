pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Sheet {
    id: dialog

    required property var session

    property var restore: null

    readonly property var labels: session.labels
    readonly property alias projectMenu: projects.menu
    readonly property bool compact: availableWidth < Skin.limits.conversation
    readonly property bool shortWindow: availableHeightUnits < Skin.limits.form
    readonly property int rowHeight: compact ? Skin.sizes.row : Skin.sizes.editorScopeRow
    readonly property int nameWidth: Math.floor((availableWidth - 2 * Skin.space.lg - 2 * Skin.space.md
        - Skin.sizes.editorScopeAction) * 0.54)
    readonly property var rows: catalog.problem ? [] : catalog.result.rows
    readonly property var selection: rows[list.currentIndex]

    objectName: "editor-scope-picker"
    targetWidth: Skin.sizes.editorScopeWidth
    targetHeight: content.implicitHeight + 2 * verticalPadding
    verticalPadding: shortWindow ? Skin.space.md : Skin.space.panel
    transformOrigin: Popup.TopLeft
    closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutside

    ScopeCatalog {
        id: catalog
        session: dialog.session
        query: search.text.trim()
        onQueryChanged: dialog.restore = null
    }

    function focusSearch() {
        if (visible && !Skin.touch) {
            search.forceActiveFocus()
        }
    }

    /**
     * У каждого проекта свой каталог и фильтр. При переходе между проектами
     * не переносим выделение и запрос из предыдущего списка.
     */
    function browse(id) {
        restore = null
        search.clear()
        catalog.browse(id)
        focusSearch()
    }

    /**
     * Закрытие отменяет запрос предпросмотра. Сохраняем адрес и проверенный
     * каталог до закрытия, переход доверяем общей защите несохранённых вкладок.
     */
    function choose(row) {
        if (!row || session.writing || catalog.busy) {
            return
        }

        const project = catalog.project
        const repos = catalog.repos

        close()

        if (!row.opened) {
            session.openRepository(project, row.key, row.tree.path, false, repos)
        }
    }

    function reload() {
        restore = selection
        catalog.reload()
        focusSearch()
    }

    /**
     * При обновлении ищем прежнюю папку, даже если изменился порядок строк.
     * Новый запрос начинается с первого совпадения, пустой — с открытой копии.
     */
    function initialIndex() {
        if (!rows.length) {
            return -1
        }

        if (restore) {
            const index = rows.findIndex(row => row.key === restore.key
                && row.tree.path === restore.tree.path)

            if (index >= 0) {
                return index
            }
        }

        return catalog.query ? 0 : Math.max(0, rows.findIndex(row => row.opened))
    }

    function toggle(key) {
        catalog.toggle(key)
        list.currentIndex = rows.findIndex(row => row.key === key)
        focusSearch()
    }

    onAboutToShow: browse(catalog.initialProject)
    onOpened: {
        focusSearch()
        Qt.callLater(list.reveal)
    }
    onClosed: catalog.browse("")

    Connections {
        target: dialog.session

        function onProjectsChanged() {
            if (dialog.visible && !catalog.entry) {
                dialog.browse(catalog.initialProject)
            }
        }
    }

    contentItem: ColumnLayout {
        id: content
        spacing: dialog.shortWindow ? Skin.space.sm : Skin.space.row
        RowLayout {
            spacing: Skin.space.sm
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: dialog.labels.editorProject
                font.pixelSize: dialog.compact ? Skin.text.compactTitle : Skin.text.panelTitle
                font.weight: Skin.text.strong
                maximumLineCount: 2
                wrapMode: Text.Wrap
            }
            DeskButton {
                objectName: "editor-trees-refresh"
                symbol: "refresh"
                enabled: !dialog.session.writing && !catalog.busy
                description: dialog.labels.editorTreesRefresh
                flatStyle: true
                onClicked: dialog.reload()
            }
            Separator { vertical: true }
            DeskButton {
                symbol: "close"
                description: dialog.labels.close
                flatStyle: true
                onClicked: dialog.close()
            }
        }
        GridLayout {
            Layout.fillWidth: true
            columns: dialog.compact ? 1 : 2
            columnSpacing: Skin.space.lg
            rowSpacing: Skin.space.md
            ScopeProject {
                id: projects
                Layout.fillWidth: dialog.compact
                Layout.minimumWidth: 0
                catalog: catalog
                onPicked: id => dialog.browse(id)
                onDismissed: dialog.focusSearch()
            }
            Search {
                id: search
                objectName: "editor-scope-query"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                clearLabel: dialog.labels.clear
                fullHint: dialog.labels.editorScopeSearch
                shortHint: dialog.labels.searchRows
                clearOnEscape: false
                onAccepted: dialog.choose(dialog.selection)
                onCleared: dialog.focusSearch()
                Keys.onDownPressed: list.incrementCurrentIndex()
                Keys.onUpPressed: list.decrementCurrentIndex()
            }
        }
        RowLayout {
            visible: !dialog.compact
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.lg
            Layout.topMargin: Skin.space.sm
            spacing: Skin.space.md
            RowLayout {
                Layout.preferredWidth: dialog.nameWidth
                Layout.maximumWidth: dialog.nameWidth
                spacing: Skin.space.sm
                Caption {
                    text: dialog.labels.repo
                    font.pixelSize: Skin.text.caption
                    color: Skin.colors.muted
                }
                Badge {
                    labelText: String(dialog.rows.length ? catalog.result.count : 0)
                    tone: Skin.colors.muted
                }
                Item { Layout.fillWidth: true }
            }
            Caption {
                objectName: "editor-scope-branch-title"
                Layout.fillWidth: true
                text: dialog.labels.treeBranch
                font.pixelSize: Skin.text.caption
                color: Skin.colors.muted
            }
        }
        Item {
            id: viewport
            readonly property int inset: dialog.narrow ? 0 : Skin.space.row

            Layout.fillHeight: true
            Layout.fillWidth: true
            // Считаем строки до фильтрации, чтобы поле не сдвигалось при наборе запроса.
            Layout.preferredHeight: Math.min(7, Math.max(3, catalog.result.total)) * dialog.rowHeight
                + Skin.space.xs
            ListView {
                id: list
                objectName: "editor-scope-list"
                Accessible.name: dialog.labels.editorWorkspace
                anchors.fill: parent
                anchors.leftMargin: -viewport.inset
                anchors.rightMargin: -viewport.inset
                clip: true
                boundsBehavior: Flickable.StopAtBounds
                highlightMoveDuration: 0
                model: dialog.rows

                /**
                 * В узком окне ветка переезжает на вторую строку. Прокручиваем
                 * после расчёта новой высоты делегатов, пока индекс ещё прежний.
                 */
                function reveal() {
                    if (dialog.visible && currentIndex >= 0) {
                        forceLayout()
                        positionViewAtIndex(currentIndex, ListView.Contain)
                    }
                }

                onWidthChanged: Qt.callLater(reveal)
                onHeightChanged: Qt.callLater(reveal)
                onModelChanged: {
                    currentIndex = dialog.initialIndex()
                    dialog.restore = null
                    Qt.callLater(reveal)
                }

                ScrollBar.vertical: ScrollBar {
                    id: scroll
                    parent: viewport
                    anchors.left: list.right
                    anchors.top: list.top
                    anchors.bottom: list.bottom
                    policy: size < 1 ? ScrollBar.AlwaysOn : ScrollBar.AlwaysOff
                    padding: Skin.space.tiny
                    contentItem: Rectangle {
                        implicitWidth: Skin.space.xs
                        radius: Skin.radius.sm
                        color: scroll.pressed ? Skin.colors.accent : Skin.colors.muted
                        opacity: scroll.hovered || scroll.pressed ? 1 : 0.5
                    }
                }
                delegate: ScopeRow {
                    width: list.width
                    height: dialog.rowHeight
                    horizontalPadding: Skin.space.lg + viewport.inset
                    labels: dialog.labels
                    language: dialog.session.desk.language
                    compact: dialog.compact
                    nameWidth: dialog.nameWidth
                    enabled: !dialog.session.writing && !catalog.busy
                    onPreview: list.currentIndex = index
                    onClicked: dialog.choose(modelData)
                    onToggle: dialog.toggle(modelData.key)
                }
            }
            EmptyList {
                anchors.fill: parent
                visible: !list.count
                labels: dialog.labels
                busy: catalog.busy
                failure: catalog.problem
                filtered: !!catalog.query && !failure
                emptyText: labels.editorNoRepo
                actionName: "editor-scope-recover"
                actionText: busy ? "" : filtered ? labels.reset : labels.retry
                onTriggered: {
                    if (filtered) {
                        search.clear()
                        dialog.focusSearch()
                    } else {
                        dialog.reload()
                    }
                }
            }
        }
        ScopeFooter {
            Layout.fillWidth: true
            desk: dialog.session.desk
            path: dialog.selection?.tree.path || ""
            compact: dialog.compact
            onCopied: dialog.focusSearch()
        }
    }
}
