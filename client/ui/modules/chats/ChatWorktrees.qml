pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import QtQuick.Controls.Basic
import "../../components"
import "../../state"
import "../../theme"

Popup {
    id: view
    required property var desk
    readonly property var labels: desk.labels
    readonly property var chat: desk.selected
    readonly property var editor: desk.editorScope
    readonly property bool sameRepo: editor?.project === project && editor.repo === repo
    readonly property var registered: sameRepo ? desk.treeDetails.find(row => row.registered) : null
    readonly property var workspace: desk.catalog.project(project)
    readonly property bool multiple: workspace?.repos?.length > 1
    readonly property bool stale: !form && (chatId !== desk.chatId || revision !== chat?.revision)
    readonly property bool allowed: desk.connected && !stale && (form
        ? !form.task && form.project === project && form.effectiveRepo === repo
        : desk.session.editable && !chat?.taskId)
    readonly property bool missing: !!current && !loading && !failure && !copies.some(t => t.path === current)
    readonly property bool loading: channel.busy
    readonly property string query: search.text.trim().toLowerCase()
    readonly property var rows: [{
        path: "",
        branch: registered?.branch || labels.treeProjectFolder,
        name: registered?.path || desk.projectTitle(project) + " / " + repo
    }].concat(copies).filter(row => [row.path, row.branch, row.name].join(" ").toLowerCase().includes(query))
    readonly property var pending: rows.find(row => row.path === chosen && chosen !== current)
    readonly property string hint: multiple && pending
        ? pending.path ? labels.treeChatSingle : labels.treeChatProject
        : labels.treeChatHint

    property string project: ""
    property string repo: ""
    property string chatId: ""
    property real revision: 0
    property string current: ""
    property string chosen: ""
    property var copies: []
    property string failure: ""
    property ChatForm form: null
    property Item owner: null

    readonly property Item overlay: desk.Overlay.overlay
    readonly property real edge: Skin.space.md
    readonly property real roomWidth: overlay.width / scale
    readonly property real roomHeight: overlay.height / scale
    readonly property bool shortWindow: roomHeight < Skin.limits.editorTabs
    parent: overlay
    padding: shortWindow ? Skin.space.md : Skin.space.panel
    width: Math.min(Skin.sizes.editorMin, roomWidth - 2 * edge)
    height: Math.min(contents.implicitHeight + 2 * padding, roomHeight - 2 * edge)
    scale: Skin.zoom
    transformOrigin: Popup.TopLeft
    modal: true
    focus: true
    background: PopupSurface { radius: Skin.radius.dialog }
    Overlay.modal: Rectangle { color: Skin.colors.menuShade }

    Channel {
        id: channel
        reader: view.desk.readers.chatTrees
    }

    /**
     * Заголовок не зависит от загруженности редактора. Для сохранённого
     * адреса без названия ветки показываем имя самой папки.
     */
    function titleFor(id, key, path) {
        const info = editor?.project === id && editor.repo === key
            ? desk.treeDetails.find(t => path ? path === t.path : t.registered) : null
        const local = project === id && repo === key ? copies.find(t => t.path === path) : null
        return info?.branch || local?.branch || (path ? path.split("/").pop() : labels.treeProjectFolder)
    }

    /**
     * Короткое окно открывается от кнопки в заголовке. Для вложенной формы
     * и маленьких экранов центрируем выбор внутри видимой области.
     */
    function position() {
        if (!owner || !visible) {
            return
        }
        const offset = owner.mapToItem(overlay, owner.width / 2, owner.height)
        const start = form ? (roomWidth - width) / 2 : offset.x / scale - width / 2
        const top = form || shortWindow ? (roomHeight - height) / 2 : offset.y / scale + edge
        x = Math.round(Math.max(edge, Math.min(start, roomWidth - edge - width)) * scale)
        y = Math.round(Math.max(edge, Math.min(top, roomHeight - edge - height)) * scale)
    }

    /**
     * Список для чата проверяет сервер чатов. Папка из редактора
     * без такого подтверждения не может стать вариантом привязки.
     */
    function refresh(path = current) {
        failure = ""
        copies = []
        chosen = current
        search.clear()
        channel.start({
            module: "editor",
            kind: "chat-worktrees",
            project,
            repo
        }, result => {
            copies = result
            chosen = path
            const index = rows.findIndex(t => t.path === chosen)
            if (index >= 0) {
                list.currentIndex = index
                list.positionViewAtIndex(index, ListView.Contain)
            } else if (path !== current) {
                failure = "treeNotFound"
            }
        }, reason => failure = reason)
    }

    /**
     * Форма нового разговора пока не имеет ревизии. Для прямого выбора
     * в шапке запоминаем и чат, и его версию до начала загрузки.
     */
    function show(trigger, selection = null) {
        const folder = chat?.workdir
        owner = trigger
        form = selection
        project = form ? form.project : folder?.projectId || ""
        repo = form ? form.effectiveRepo : folder?.repoKey || desk.catalog.primaryRepo(project)
        chatId = desk.chatId
        revision = chat?.revision || 0
        current = form ? form.worktree : folder?.worktreePath || ""
        if (!allowed || !project || !repo) {
            return
        }
        refresh()
        open()
    }

    function reset() {
        close()
        channel.reset()
        copies = []
        project = ""
        repo = ""
    }

    /**
     * Ветка уже создана, но чат по-прежнему связан с исходной папкой.
     * Заново читаем разрешённые пути и просим подтвердить смену области.
     */
    function create() {
        desk.newTree.show(project, repo, "choose", row => {
            if (visible && allowed) {
                refresh(row.registered ? "" : row.path)
            }
        }, current)
    }

    /**
     * Вложенная форма ждёт своего «Применить». Для открытого чата штатная
     * операция проверяет переход и исходную версию через workdir/preview.
     */
    function apply() {
        if (!pending || !allowed || loading || failure) {
            return
        }
        const path = pending.path
        if (form) {
            form.chooseTree(path)
        } else {
            const workdir = {kind: "project", projectId: project, repoKey: repo}
            if (path) {
                workdir.worktreePath = path
            }
            desk.session.perform("workspace", {options: {taskId: null, workdir}})
        }
        close()
    }

    onOpened: position()
    onHeightChanged: position()
    onWidthChanged: position()
    onRoomWidthChanged: position()
    onRoomHeightChanged: position()
    onClosed: {
        channel.reset()
        form = null
        owner = null
    }

    contentItem: ColumnLayout {
        id: contents
        objectName: "chat-worktree-content"
        spacing: Skin.space.sm
        RowLayout {
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.xs
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: view.labels.treeChatPicker
                font.weight: Skin.text.strong
                font.pixelSize: Skin.text.title
            }
            DeskButton {
                objectName: "chat-root-create"
                text: view.labels.treeNew
                symbol: "plus"
                selected: true
                enabled: view.allowed && !view.loading
                onClicked: view.create()
            }
            DeskButton {
                objectName: "chat-root-close"
                description: view.labels.close
                symbol: "close"
                flatStyle: true
                onClicked: view.close()
            }
        }
        Search {
            id: search
            objectName: "trees-filter"
            Layout.fillWidth: true
            placeholderText: view.labels.treeSearch
            clearLabel: view.labels.clear
            onTextChanged: {
                list.currentIndex = 0
                view.chosen = view.current
            }
            Keys.onDownPressed: list.incrementCurrentIndex()
            Keys.onUpPressed: list.decrementCurrentIndex()
            onAccepted: view.chosen = view.rows[list.currentIndex]?.path ?? view.current
        }
        RowLayout {
            Layout.fillWidth: true
            visible: view.loading || !!view.failure || view.stale || view.missing
            StateMessage {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                labels: view.labels
                failure: view.stale ? "expired" : view.failure || (view.missing ? "treeNotFound" : "")
                busy: view.loading
            }
            DeskButton {
                visible: !view.loading && !view.stale
                symbol: "refresh"
                description: view.labels.reload
                onClicked: view.refresh()
            }
        }
        ListView {
            id: list
            visible: !view.loading && !view.failure && !view.stale
            Layout.fillWidth: true
            Layout.fillHeight: true
            implicitHeight: Math.max(1, Math.min(count, 5)) * Skin.sizes.row
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            model: view.rows
            ScrollBar.vertical: ScrollBar {}
            StateMessage {
                anchors.centerIn: parent
                visible: !list.count
                width: parent.width
                labels: view.labels
                filtered: true
            }
            delegate: AbstractButton {
                id: row
                required property int index
                required property var modelData
                readonly property bool active: view.current === modelData.path
                readonly property bool marked: view.chosen === modelData.path
                readonly property bool editing: view.sameRepo && view.editor.worktree === modelData.path
                readonly property var info: view.sameRepo
                    ? view.desk.treeDetails.find(t => t.path === modelData.path) : null
                objectName: "chat-root-" + index
                Accessible.name: modelData.branch + " " + modelData.path
                Accessible.checked: marked
                height: Skin.sizes.row
                width: list.width
                leftPadding: Skin.space.lg
                rightPadding: Skin.space.lg
                enabled: view.allowed
                onClicked: view.chosen = modelData.path
                background: ActionSurface {
                    control: row
                    selected: row.marked
                }
                contentItem: RowLayout {
                    spacing: Skin.space.row
                    Glyph {
                        name: row.marked ? "check" : !row.modelData.path ? "opened" :
                            row.info?.pipeline ? "pipeline" : "branch"
                        ink: row.marked ? Skin.colors.accent : Skin.colors.muted
                    }
                    ColumnLayout {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        spacing: Skin.space.micro
                        Caption {
                            Layout.fillWidth: true
                            color: row.marked ? Skin.colors.accent : Skin.colors.ink
                            text: row.modelData.branch || row.modelData.name
                            font.pixelSize: Skin.text.label
                            font.weight: Skin.text.strong
                            elide: Text.ElideMiddle
                        }
                        Caption {
                            Layout.fillWidth: true
                            color: Skin.colors.muted
                            text: row.modelData.path || row.modelData.name
                            font.pixelSize: Skin.text.caption
                            elide: Text.ElideMiddle
                        }
                    }
                    Badge {
                        visible: row.active || row.editing || !!row.info?.task
                        labelText: row.active ? view.labels.treeCurrent : row.editing
                            ? view.labels.treeActive : "#" + (row.info?.task || "")
                        tone: row.active ? Skin.colors.ok : Skin.colors.muted
                    }
                }
            }
        }
        Separator {
            Layout.fillWidth: true
            Layout.topMargin: Skin.space.tool
            Layout.bottomMargin: Skin.space.tool
        }
        Caption {
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.xs
            color: Skin.colors.soft
            text: view.hint
            visible: !view.shortWindow || !!view.pending
            wrapMode: Text.Wrap
            elide: Text.ElideNone
        }
        RowLayout {
            visible: !!view.pending
            Layout.fillWidth: true
            Item { Layout.fillWidth: true }
            DeskButton {
                text: view.labels.cancel
                flatStyle: true
                visible: view.width >= Skin.limits.form
                onClicked: view.close()
            }
            DeskButton {
                objectName: "chat-root-accept"
                Layout.maximumWidth: view.availableWidth
                text: view.form ? view.labels.treePick : view.labels.treeChatApply
                primary: true
                enabled: view.allowed && !view.loading && !view.failure
                onClicked: view.apply()
            }
        }
    }
}
