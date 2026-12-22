pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import QtQuick.Controls.Basic
import "../../components"
import "../../theme"

ColumnLayout {
    id: view
    required property var session
    required property real availableHeight
    readonly property var labels: session.labels
    readonly property int total: session.trees.length
    readonly property bool many: total > rows && availableHeight >= Skin.limits.minimumHeight
    readonly property string query: many && filtering ? filter.text.trim().toLowerCase() : ""
    readonly property var copies: query ? session.trees.filter(row =>
        (row.branch + " " + row.path).toLowerCase().includes(query)) : session.trees
    readonly property var chat: session.desk.selected
    readonly property var chatFolder: chat?.workdir
    readonly property string chatPath: chat?.archived ? ""
        : chatFolder?.worktreePath || chatFolder?.path || ""
    readonly property var events: session.surface.host.events
    readonly property string current: session.root
    readonly property alias actions: menu
    readonly property int rowHeight: Skin.sizes.formRow + Skin.space.xs
    readonly property int rows: Math.max(1, Math.min(4, Math.floor(availableHeight * 0.38 / rowHeight)))
    readonly property bool expanded: unfolded ?? total > 1
    property bool filtering: false
    property var unfolded: null
    property string failure: ""
    spacing: 0

    /**
     * В проектной папке без ключа учитываем основной репозиторий проекта.
     * Явный путь можно сопоставить только по точному совпадению.
     */
    function isLinked(row) {
        const folder = chatFolder
        if (!folder || chat.archived || chat.taskId) {
            return false
        }
        if (folder.kind === "path") {
            return row.path === folder.path
        }

        const key = folder.repoKey || session.desk.catalog.primaryRepo(folder.projectId)
        return folder.projectId === session.project && key === session.repo
            && (folder.worktreePath ? row.path === folder.worktreePath : !!row.registered)
    }

    /**
     * Данные о занятости запрашиваем только для видимых строк с запасом на прокрутку.
     * Путь связывает строку с ответом, поэтому порядок выдачи Git не имеет значения.
     */
    function inspect() {
        if (!list.visible || !session.ready || !session.desk.connected || !copies.length) {
            return
        }

        const first = Math.max(0, Math.floor((list.contentY - list.originY) / rowHeight))
        const paths = copies.slice(first, first + rows + 1).map(row => row.path)
        session.request(session.overview, "worktrees", {paths}, result => {
            session.treeDetails = result.trees
            failure = ""
        }, reason => {
            session.treeDetails = []
            failure = reason
        })
    }

    /**
     * Выбранная папка может находиться ниже видимой части списка.
     * До позиционирования дожидаемся появления делегатов после смены модели.
     */
    function locate() {
        const index = copies.findIndex(row => row.path === current)
        if (list.visible && index >= 0) {
            list.positionViewAtIndex(index, ListView.Contain)
        }
        check.restart()
    }

    /**
     * Меняем только область редактора. Предупреждение о вкладках появляется
     * до смены корня, включая переход прямо к изменениям в другой папке.
     */
    function choose(row, changes = false) {
        if (row.path === current) {
            if (changes) {
                session.git.tab = "changes"
            }
            session.surface.showPanel(changes ? "git" : "files")
            return
        }
        session.change(() => {
            session.selectRepo(session.repo, row.path)
            session.surface.showPanel(changes ? "git" : "files")
        })
    }

    /**
     * Команда из меню передаёт в новый чат выбранную строку. Текущий файл
     * редактора и уже открытый разговор остаются в своих папках.
     */
    function compose(row) {
        const scope = session.chatScope(row)
        if (!scope) {
            session.fail("treeChatProjectMain")
            return
        }
        session.surface.showChat()
        events.compose(scope)
    }

    /**
     * После создания список обновляется и при выборе «Остаться».
     * Перед открытием новой папки редактор вновь сверяет её с каталогом.
     */
    function create() {
        const project = session.project
        const repo = session.repo
        session.desk.newTree.show(project, repo, "editor", (row, next) => {
            if (session.project !== project || session.repo !== repo) {
                return
            }
            unfolded = true
            filtering = false
            if (next === "editor") {
                session.openRepository(project, repo, row.path, false)
            } else if (next === "chat") {
                compose(row)
            }
        }, current)
    }

    /**
     * Метки привязки важнее общего статуса. Для фоновых чатов сервер передаёт
     * только количество ссылок, имя исполнителя есть у открытого разговора.
     */
    function subtitle(row, info, linked) {
        if (info?.task) {
            return (info.pipeline ? labels.treePipeline : labels.treeSandbox).replace("{task}", info.task)
        }
        if (linked && chat.modelRef?.provider && !(info?.chats > 1)) {
            return labels.treeAgentChat.replace("{agent}", chat.modelRef.provider)
        }
        if (linked || info?.chats) {
            return labels.treeChatCount.replace("{count}", info?.chats || 1)
        }
        if (row.path === current) {
            return labels.treeActive
        }
        if (row.main) {
            return labels.treePrimary
        }
        if (info?.changes > 0) {
            return labels.treeModified
        }
        return labels[info?.blocked] || (info?.version ? labels.treeFree : labels.treeChangesUnknown)
    }

    Timer {
        id: check
        interval: Skin.motion.search
        onTriggered: view.inspect()
    }
    Connections {
        target: view.events
        function onTreesChanged(project, repo) {
            if (project === view.session.project && repo === view.session.repo) {
                view.session.reloadTrees()
            }
        }
    }
    Connections {
        target: view.session
        function onRefresh() {
            check.restart()
        }
        function onReset() {
            menu.close()
            view.filtering = false
            view.failure = ""
        }
    }
    onCopiesChanged: Qt.callLater(locate)
    onChatPathChanged: check.restart()
    onFilteringChanged: {
        if (filtering) {
            filter.forceActiveFocus()
        } else {
            filter.clear()
        }
    }
    onManyChanged: {
        if (!many) {
            filtering = false
        }
    }
    onExpandedChanged: {
        if (!expanded) {
            filtering = false
        }
    }

    RowLayout {
        Layout.fillWidth: true
        Layout.leftMargin: Skin.space.md
        Layout.rightMargin: Skin.space.lg
        Layout.preferredHeight: Skin.sizes.formRow
        Layout.maximumHeight: Skin.sizes.formRow
        Layout.minimumHeight: Skin.sizes.formRow
        spacing: Skin.space.sm

        AbstractButton {
            id: expand
            objectName: "trees-toggle"
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumWidth: 0
            Accessible.name: view.labels.worktrees
            Accessible.checked: view.expanded
            onClicked: view.unfolded = !view.expanded

            background: Item {}
            contentItem: RowLayout {
                spacing: Skin.space.sm
                Glyph {
                    name: "right"
                    size: Skin.sizes.iconSmall
                    rotation: view.expanded ? 90 : 0
                    ink: Skin.colors.muted
                }
                Caption {
                    text: view.labels.worktrees
                    font.pixelSize: Skin.text.brand
                    font.weight: Skin.text.strong
                }
                Badge {
                    labelText: String(view.total)
                    tone: Skin.colors.muted
                }
                Item { Layout.fillWidth: true }
            }
        }
        DeskButton {
            id: find
            objectName: "trees-search"
            visible: view.expanded && view.many
            flatStyle: true
            symbol: "search"
            description: view.labels.treeSearch
            selected: view.filtering
            onClicked: view.filtering = !view.filtering
        }
        DeskButton {
            objectName: "trees-create"
            symbol: "plus"
            text: find.visible && view.width < Skin.limits.minimum ? "" : view.labels.treeNew
            description: view.labels.treeCreate
            selected: true
            labelWeight: Skin.text.medium
            enabled: !view.session.writing && view.session.desk.connected
            onClicked: view.create()
        }
    }

    Search {
        id: filter
        objectName: "trees-query"
        Layout.fillWidth: true
        Layout.leftMargin: Skin.space.md
        Layout.rightMargin: Skin.space.md
        Layout.bottomMargin: Skin.space.sm
        visible: view.expanded && view.many && view.filtering
        placeholderText: view.labels.treeSearch
        clearLabel: view.labels.clear
        Keys.onEscapePressed: view.filtering = false
    }

    ListView {
        id: list
        visible: view.expanded
        Layout.fillWidth: true
        Layout.leftMargin: Skin.space.md
        Layout.rightMargin: Skin.space.md
        Layout.bottomMargin: Skin.space.md
        Layout.preferredHeight: Math.max(1, Math.min(view.rows, count)) * view.rowHeight
        Layout.maximumHeight: Layout.preferredHeight
        Layout.minimumHeight: view.rowHeight
        clip: true
        model: view.copies
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: ScrollBar {}
        onContentYChanged: check.restart()
        onHeightChanged: check.restart()
        onVisibleChanged: Qt.callLater(view.locate)
        StateMessage {
            anchors.centerIn: parent
            width: parent.width
            visible: !list.count && !!view.query
            labels: view.labels
            filtered: true
        }

        delegate: AbstractButton {
            id: tree
            required property int index
            required property var modelData
            readonly property var info: view.session.treeDetails.find(row => row.path === modelData.path)
            readonly property bool active: modelData.path === view.current
            readonly property bool linked: view.isLinked(modelData)
            readonly property int changes: active && view.session.git.snapshot ? view.session.git.count
                : info?.changes ?? -1
            readonly property string title: (active ? view.session.git.branch : info?.branch)
                || modelData.branch || modelData.name
            readonly property string summary: view.subtitle(modelData, info, linked)
            objectName: "trees-row-" + index
            width: list.width
            height: view.rowHeight
            leftPadding: Skin.space.lg
            rightPadding: Skin.space.tool
            Accessible.name: title + " " + summary + " " + modelData.path
            Accessible.checked: active
            ToolTip.text: modelData.path + (changes > 0
                ? "\n" + view.labels.treeCount.replace("{count}", changes) : "")
            ToolTip.delay: Skin.motion.hint
            ToolTip.visible: hovered && !menu.visible && !more.hovered
            onClicked: {
                if (info?.blocked === "treeUnavailable") {
                    view.session.fail(info.blocked)
                } else {
                    view.choose(modelData)
                }
            }

            background: ActionSurface {
                control: tree
                selected: tree.active
                Rectangle {
                    visible: tree.active
                    anchors.verticalCenter: parent.verticalCenter
                    width: Skin.sizes.mark
                    height: Skin.sizes.avatar
                    radius: Skin.radius.mark
                    color: Skin.colors.accent
                }
            }
            contentItem: RowLayout {
                spacing: Skin.space.row
                Glyph {
                    name: tree.active ? "check" : tree.info?.pipeline ? "pipeline"
                        : tree.modelData.main ? "opened" : "branch"
                    size: Skin.sizes.icon
                    ink: tree.active ? Skin.colors.accent : tree.info?.pipeline ?
                        Skin.colors.accents[1] : Skin.colors.muted
                }
                ColumnLayout {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    spacing: Skin.space.micro
                    Caption {
                        Layout.fillWidth: true
                        text: tree.title
                        font.pixelSize: Skin.text.label
                        font.weight: tree.active ? Skin.text.strong : Skin.text.medium
                        color: tree.active ? Skin.colors.accent : Skin.colors.ink
                        elide: Text.ElideMiddle
                    }
                    Caption {
                        Layout.fillWidth: true
                        text: tree.summary
                        font.pixelSize: Skin.text.caption
                        color: tree.linked ? Skin.colors.ok : tree.info?.pipeline ?
                            Skin.colors.accents[1] : Skin.colors.muted
                    }
                }
                Badge {
                    visible: tree.changes > 0
                    labelText: String(tree.changes)
                    tone: Skin.colors.pending
                }
                DeskButton {
                    id: more
                    objectName: "trees-more-" + tree.index
                    symbol: "more"
                    flatStyle: true
                    selected: menu.visible && tree.modelData.path === menu.tree.path
                    description: view.labels.treeActions
                    onClicked: menu.show(more, tree.modelData)
                }
            }
        }
    }

    WorktreeActions {
        id: menu
        shelf: view
    }
}
