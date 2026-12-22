pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../state"
import "../theme"

Sheet {
    id: dialog

    required property var desk
    readonly property var labels: desk.labels
    readonly property bool writing: writer.busy
    readonly property bool loading: loader.busy
    readonly property var main: trees.find(row => row.main)
    readonly property var candidates: refs.filter(row => !reuse || row.kind === "local")
    readonly property var source: candidates.find(row => row.ref === reference)
    readonly property string name: reuse ? source?.name || "" : branch.text.trim()
    readonly property var occupied: trees.find(row => row.branch === name && !!name
        && row.blocked !== "treeDetached")
    readonly property bool cannotAttach: !!occupied?.main && !occupied.registered
        && (next === "chat" || chooseOnly)
    readonly property bool duplicate: !reuse && refs.some(row => row.ref === "refs/heads/" + name)
    readonly property string suggested: main && name ? main.path + "-" + name.replace(/\//g, "-") : ""
    readonly property string folder: directory.text.trim()
    readonly property bool invalidPath: !!folder && (!main || trees.some(row => row.path === folder)
        || folder.slice(0, folder.lastIndexOf("/")) !== main.path.slice(0, main.path.lastIndexOf("/"))
        || !folder.startsWith("/") || folder.includes("\\") || folder.endsWith("/")
        || folder.split("/").pop().startsWith("."))
    readonly property bool invalidName: !!name && (name.includes("..") || name.includes("//")
        || name.startsWith("-") || name.startsWith("/") || name.endsWith("/") || name.endsWith(".")
        || name.includes("@{") || /[\s~^:?*\\\[]/.test(name) || name === "HEAD"
        || name.split("/").some(part => part.startsWith(".") || part.endsWith(".lock")))
    readonly property bool ready: !loading && !writing && desk.connected && !!source
        && !["treeUnavailableReply", "treeStale"].includes(failure)
        && (occupied ? !cannotAttach && occupied.blocked !== "treeUnavailable"
            : !!name && !!folder && !duplicate && !invalidPath && !invalidName)
    readonly property bool chooseOnly: next === "choose"

    property string project: ""
    property string repo: ""
    property string reference: ""
    property string basePath: ""
    property string next: "editor"
    property string failure: ""
    property var customPath: null
    property bool reuse: false
    property var trees: []
    property var refs: []
    property var callback: null
    signal changed(string project, string repo)

    targetWidth: Skin.limits.shortSheet
    targetHeight: body.implicitHeight + 2 * padding
    closePolicy: writing ? Popup.NoAutoClose : Popup.CloseOnEscape

    Channel {
        id: loader
        reader: dialog.desk.readers.worktreeRefs
    }
    Channel {
        id: writer
        reader: dialog.desk.readers.worktreeAdd
    }
    Operation {
        registry: dialog.desk.operations
        running: dialog.writing
        label: dialog.labels.treeWorking
        description: dialog.repo
        symbol: "branch"
    }

    /**
     * Список ссылок загружается заново при каждом открытии. Передаём видимый
     * коммит, даже если исходная ветка с тех пор успела переместиться на сервере.
     */
    function refresh() {
        failure = ""
        refs = []
        trees = []
        loader.start({
            module: "editor",
            kind: "worktrees",
            project,
            repo,
            refs: true
        }, result => {
            trees = result.trees
            refs = result.branches
            selectSource()
            if (!refs.length) {
                failure = "treeNoBranches"
            }
        }, reason => failure = reason)
    }

    /**
     * Для нового ворктри чата предлагаем отдельное имя. Нажатие «Отмена»
     * до подтверждения не создаёт ветку и не меняет выбранный разговор.
     */
    function show(id, key, action, done, path = "") {
        if (writing || visible || !id || !key) {
            return
        }

        project = id
        repo = key
        basePath = path
        next = action
        callback = done
        reuse = false
        reference = ""
        customPath = null
        branch.text = chooseOnly ? "chat/" + Date.now().toString(36) : ""
        scroll.contentY = 0
        refresh()
        open()
    }

    /**
     * Для готовой ветки предлагаем сначала свободную. Список занятых остаётся
     * доступным, чтобы сразу открыть уже существующую рабочую копию.
     */
    function selectSource() {
        const base = basePath || trees.find(row => row.registered)?.path
        const first = candidates.find(row => reuse ? !row.occupied : base && row.occupied === base)
        const fallback = candidates.find(row => row.current)
        reference = (first || fallback || candidates[0])?.ref || ""
    }

    /**
     * Вызов возвращается владельцу только после закрытия этой формы.
     * Он может сразу показать подтверждение потери несохранённых вкладок.
     */
    function finish(tree) {
        const done = callback
        const action = next
        close()
        done(tree, action)
    }

    /**
     * Подтверждение относится к одной паре ветки и папки. При обрыве связи
     * повторной записи нет. Обновление списка обнаружит результат на сервере.
     */
    function submit() {
        if (!ready) {
            return
        }
        if (occupied) {
            finish(occupied)
            return
        }

        failure = ""
        writer.start({
            module: "editor",
            kind: "worktree-add",
            project,
            repo,
            root: main.path,
            branch: reuse ? "" : name,
            ref: source.ref,
            version: source.commit,
            folder,
            confirmed: true
        }, created => {
            changed(project, repo)
            finish(created)
        }, reason => {
            failure = reason === "offline" ? "treeUnavailableReply" : reason
            changed(project, repo)
        })
    }

    onClosed: {
        loader.reset()
        if (writing) {
            writer.reset()
        }
        refs = []
        trees = []
        callback = null
    }

    contentItem: ColumnLayout {
        id: body
        spacing: Skin.space.lg
        RowLayout {
            spacing: Skin.space.md
            Glyph {
                name: "branch"
                ink: Skin.colors.accent
            }
            Caption {
                Layout.fillWidth: true
                text: dialog.labels.treeCreate
                font.pixelSize: Skin.text.dialogTitle
                font.weight: Skin.text.strong
            }
            DeskButton {
                objectName: "worktree-close"
                enabled: !dialog.writing
                flatStyle: true
                symbol: "close"
                description: dialog.labels.close
                onClicked: dialog.close()
            }
        }
        Caption {
            Layout.fillWidth: true
            color: Skin.colors.soft
            text: (dialog.desk.catalog.project(dialog.project)?.title || dialog.project)
                + "  /  " + dialog.repo
            elide: Text.ElideMiddle
        }
        RowLayout {
            visible: !!dialog.failure || dialog.loading
            Layout.fillWidth: true
            StateMessage {
                objectName: "worktree-failure"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                labels: dialog.labels
                failure: dialog.failure
                busy: dialog.loading
            }
            DeskButton {
                visible: !dialog.loading
                symbol: "refresh"
                description: dialog.labels.reload
                onClicked: dialog.refresh()
            }
        }
        Flickable {
            id: scroll
            Layout.fillWidth: true
            Layout.fillHeight: true
            visible: !!dialog.refs.length
            enabled: !dialog.writing
            implicitHeight: form.implicitHeight
            contentHeight: form.implicitHeight
            contentWidth: width
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            ScrollBar.vertical: ScrollBar {}
            ColumnLayout {
                id: form
                width: scroll.width - Skin.space.sm
                spacing: Skin.space.sm
                RowLayout {
                    Layout.fillWidth: true
                    spacing: Skin.space.sm
                    Repeater {
                        model: [dialog.labels.treeNewBranch, dialog.labels.treeReuse]
                        DeskButton {
                            required property int index
                            required property string modelData
                            objectName: "worktree-mode-" + index
                            Layout.preferredWidth: 1
                            Layout.minimumWidth: 0
                            Layout.fillWidth: true
                            selected: dialog.reuse === (index === 1)
                            text: modelData
                            labelWeight: Skin.text.medium
                            onClicked: {
                                dialog.reuse = index === 1
                                dialog.customPath = null
                                dialog.selectSource()
                            }
                        }
                    }
                }
                Heading {
                    text: dialog.reuse ? dialog.labels.treeBranch : dialog.labels.treeSource
                }
                Choice {
                    objectName: "worktree-ref"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    value: dialog.reference
                    items: dialog.candidates.map(item => ({
                        id: item.ref,
                        label: item.kind === "remote" ? item.ref : item.name
                    }))
                    label: dialog.labels.treeSource
                    onPicked: id => dialog.reference = id
                }
                Heading {
                    visible: !dialog.reuse
                    text: dialog.labels.treeName
                }
                Search {
                    id: branch
                    objectName: "worktree-name"
                    Layout.fillWidth: true
                    visible: !dialog.reuse
                    searchIcon: false
                    placeholderText: "feat/quick-open"
                    maximumLength: 250
                    clearLabel: dialog.labels.clear
                    invalid: dialog.invalidName || (dialog.duplicate && !dialog.occupied)
                    onAccepted: dialog.submit()
                }
                Hint {
                    visible: !dialog.occupied && (dialog.duplicate || dialog.invalidName)
                    text: dialog.duplicate ? dialog.labels.treeOccupied : dialog.labels.treeInvalid
                    color: Skin.colors.warn
                }
                Heading {
                    visible: !dialog.occupied
                    text: dialog.labels.treeFolder
                }
                Search {
                    id: directory
                    objectName: "worktree-folder"
                    Layout.fillWidth: true
                    visible: !dialog.occupied
                    searchIcon: false
                    maximumLength: 4096
                    text: dialog.customPath ?? dialog.suggested
                    clearLabel: dialog.labels.clear
                    invalid: dialog.invalidPath
                    onTextEdited: dialog.customPath = text
                    onCleared: dialog.customPath = null
                    onAccepted: dialog.submit()
                }
                Hint {
                    visible: !dialog.occupied
                    text: dialog.invalidPath ? dialog.labels.treeFolderError : dialog.labels.treeSibling
                    color: dialog.invalidPath ? Skin.colors.warn : Skin.colors.muted
                }
                Heading {
                    visible: !dialog.chooseOnly
                    text: dialog.labels.treeAfter
                }
                Choice {
                    objectName: "worktree-next"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    visible: !dialog.chooseOnly
                    label: dialog.labels.treeAfter
                    value: dialog.next
                    items: [
                        {id: "editor", label: dialog.labels.projectOpenEditor},
                        {id: "chat", label: dialog.labels.treeNewChat},
                        {id: "stay", label: dialog.labels.treeStay}
                    ]
                    onPicked: value => dialog.next = value
                }
                Hint {
                    Layout.topMargin: Skin.space.md
                    Layout.bottomMargin: Skin.space.xs
                    text: dialog.cannotAttach ? dialog.labels.treeChatProjectMain
                        : dialog.occupied?.blocked === "treeUnavailable" ? dialog.labels.treeUnavailable
                        : dialog.occupied ? dialog.labels.treeAlreadyOpen + "\n" + dialog.occupied.path
                        : dialog.labels.treeFromCommit.replace("{commit}", dialog.source?.commit.slice(0, 10)
                            || "—")
                    color: dialog.occupied ? Skin.colors.pending : Skin.colors.muted
                }
            }
        }
        Separator { Layout.fillWidth: true }
        RowLayout {
            Layout.fillWidth: true
            Item { Layout.fillWidth: true }
            DeskButton {
                text: dialog.labels.cancel
                flatStyle: true
                visible: !dialog.narrow
                enabled: !dialog.writing
                onClicked: dialog.close()
            }
            DeskButton {
                objectName: "worktree-submit"
                Layout.maximumWidth: dialog.availableWidth
                labelWeight: Skin.text.medium
                primary: true
                enabled: dialog.ready
                text: dialog.writing ? dialog.labels.treeWorking
                    : dialog.occupied && dialog.chooseOnly ? dialog.labels.treePick
                    : dialog.occupied && dialog.next === "chat" ? dialog.labels.treeNewChat
                    : dialog.occupied && dialog.next === "stay" ? dialog.labels.close
                    : dialog.occupied ? dialog.labels.treeOpen
                    : dialog.chooseOnly ? dialog.labels.treeCreateSelect
                    : dialog.next === "editor" ? dialog.labels.treeCreateOpen
                    : dialog.next === "chat" ? dialog.labels.treeStartChat : dialog.labels.treeCreateOnly
                symbol: dialog.occupied ? "opened" : "plus"
                onClicked: dialog.submit()
            }
        }
    }

    component Heading: Caption {
        Layout.fillWidth: true
        Layout.topMargin: Skin.space.md
        font.weight: Skin.text.medium
        color: Skin.colors.soft
    }

    component Hint: Caption {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        wrapMode: Text.Wrap
        elide: Text.ElideNone
        lineHeight: Skin.text.reading
        font.pixelSize: Skin.text.caption
        color: Skin.colors.muted
    }
}
