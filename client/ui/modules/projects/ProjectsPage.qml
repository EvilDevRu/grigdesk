pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: screen
    required property var host
    required property string page
    required property var memory
    readonly property var desk: host.nav.desk
    readonly property var labels: desk.labels
    readonly property ProjectSession session: desk.projectSession
    readonly property ProjectForm form: session.form
    readonly property bool split: width >= Skin.limits.projectsSplit
    readonly property bool mobile: detail.width < Skin.limits.header
    readonly property bool narrow: detail.width < Skin.limits.split
    readonly property bool tiny: detail.width < Skin.limits.projectHeader
    readonly property int inset: mobile ? Skin.space.xl : Skin.space.section
    readonly property var activeTab: content.item
    readonly property var dialog: [actions, repoEditor, configEditor].find(p => p.visible)
        || activeTab?.dialog || null
    readonly property var selectedRepo: actions.visible ? actions.repo : null
    readonly property string title: form.title || (form.creating ? labels.projectNew : session.selected)
    property int sidebar: memory.sidebar || Skin.sizes.projectDirectory
    property bool entered: false

    objectName: "projects-page"
    clip: true
    color: Skin.colors.base

    /**
     * На телефоне возвращаемся сначала в список проектов. Если карточка
     * изменена, пользователь подтверждает отказ от черновика.
     */
    function goBack() {
        if (split || !session.opened) {
            return false
        }

        session.guard(() => {
            session.opened = false
            session.stopReads()
        })
        return true
    }

    /**
     * Открываем редактор только для зарегистрированной папки. Вложенная
     * рабочая копия передаётся по полному пути, чтобы не потерять ветку.
     */
    function openEditor(repo, changes = false) {
        if (canEdit(repo)) {
            const root = repo.dir.replace(/\/+$/, "") || "/"
            host.events.projectEditor(session.selected, repo.key, root, changes)
        }
    }

    function canEdit(repo) {
        return !session.archive && !!repo?.saved && !session.writing
            && !["missing", "file", "dir", "denied"].includes(repo.state)
    }

    /**
     * Зарегистрированная папка адресуется парой проект и метка даже для
     * worktree. Поле worktreePath сервер принимает только для другого дерева.
     */
    function chat(repo) {
        if (canChat(repo)) {
            host.events.compose({
                project: session.selected,
                repo: repo.key
            })
        }
    }

    function canChat(repo) {
        return !session.archive && !host.context.writing && !session.writing && !!repo?.saved
            && !["missing", "file", "denied"].includes(repo.state)
    }

    function showActions(repo) {
        actions.repoIndex = repo?.index ?? -1
        actions.open()
    }

    function editRepo(repo = null) {
        repoEditor.show(repo)
    }

    function editConfig(group) {
        configEditor.show(group)
    }

    /**
     * Маршруты уже умеют восстанавливать проект из памяти раздела.
     * Переход не должен менять фильтр чатов или открывать первый профиль.
     */
    function follow(kind) {
        if (kind === "routes") {
            host.memories.set("routes", {profile: session.selected})
        }
        const target = kind === "factory" ? "pipeline" : kind
        const entry = host.nav.allLeft.concat(host.nav.allRight).find(r => r.id === target)

        if (entry) {
            host.nav.choose(entry)
        }
    }

    function hasTarget(kind) {
        return ["routes", "factory", "db", "ssh", "github", "telegram", "showcase"].includes(kind)
            && host.nav.allLeft.concat(host.nav.allRight)
                .some(r => r.id === (kind === "factory" ? "pipeline" : kind))
    }

    /**
     * Для всех состояний проверки определён локальный ключ подписи.
     * Сообщения сервера не участвуют в выборе перевода.
     */
    function stateLabel(repo) {
        switch (repo?.state) {
        case "worktree":
            return labels.projectTree
        case "git":
            return labels.projectGit
        case "dir":
            return labels.projectPlain
        case "missing":
            return labels.projectMissing
        case "denied":
            return labels.projectDenied
        case "file":
            return labels.projectFile
        case "timeout":
            return labels.projectTimeout
        case "draft":
            return labels.projectPending
        default:
            return session.status.busy ? labels.projectChecking : labels.projectUnchecked
        }
    }

    /**
     * Скорость выбирается только из перечисления исполнителя. Неизвестное
     * значение выводится как обычная строка, без поиска по каталогу переводов.
     */
    function speedLabel(value) {
        if (!value) {
            return labels.projectInherit
        }

        return ["standard", "fast", "ultrafast"].includes(value) ? labels[value] : value
    }

    /**
     * Русские формы учитывают исключение для 11–14. Английское единственное
     * число относится только к единице, независимо от последней цифры.
     */
    function amount(key, count) {
        const last = count % 10
        const teens = count % 100 >= 11 && count % 100 <= 14
        let suffix = count === 1 ? "One" : "Many"
        if (desk.language === "ru" && !teens) {
            suffix = last === 1 ? "One" : last >= 2 && last <= 4 ? "Few" : "Many"
        }

        return labels[key + suffix].replace("{count}", count)
    }

    /**
     * Пустой и недоступный снимки различаются. Слово «новых» показываем
     * только для набора, целиком состоящего из добавленных файлов.
     */
    function changeLabel(repo) {
        if (repo?.files === undefined) {
            return ["git", "worktree"].includes(repo?.state) ? labels.projectNoGit : stateLabel(repo)
        }
        if (!repo.files) {
            return labels.projectClean
        }

        return amount(repo.files === repo.fresh ? "projectFresh" : "projectFiles", repo.files)
    }

    Component.onCompleted: {
        session.split = split
        session.enter()
        entered = true
    }
    onSplitChanged: {
        if (entered) {
            session.split = split
            if (split && !session.ready && !session.detail.busy && !session.directory.busy
                    && session.scoped.length) {
                session.select(session.scoped[0].id, false)
            }
        }
    }
    Connections {
        target: screen.host
        function onLeaving() {
            screen.memory.sidebar = screen.sidebar
            screen.session.leave()
        }
    }

    RowLayout {
        anchors.fill: parent
        spacing: 0

        Directory {
            Layout.preferredWidth: screen.split ? screen.sidebar : screen.width
            Layout.fillWidth: !screen.split
            Layout.fillHeight: true
            visible: screen.split || !screen.session.opened
            page: screen
        }
        Divider {
            objectName: "project-divider"
            visible: screen.split
            Layout.fillHeight: true
            startWidth: screen.sidebar
            rightSide: false
            label: screen.labels.projectWidth
            onResizeTo: value => screen.sidebar = Math.max(Skin.sizes.projectMin,
                Math.min(Skin.sizes.projectMax, value))
            onRestore: screen.sidebar = Skin.sizes.projectDirectory
        }
        ColumnLayout {
            id: detail
            visible: screen.split || screen.session.opened
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumWidth: 0
            Layout.minimumHeight: 0
            spacing: 0

            ProjectHeader {
                page: screen
                visible: screen.session.ready || !screen.split
                Layout.fillWidth: true
            }
            Notice {
                visible: !!screen.session.failure && screen.session.ready
                Layout.fillWidth: true
                Layout.margins: screen.inset
                message: screen.labels[screen.session.failure] || screen.labels.invalid
                closeLabel: screen.labels.close
                onDismiss: screen.session.failure = ""
            }
            ColumnLayout {
                visible: !screen.session.ready
                Layout.fillWidth: true
                Layout.fillHeight: true
                spacing: Skin.space.md
                Item { Layout.fillHeight: true }
                StateMessage {
                    Layout.fillWidth: true
                    Layout.margins: screen.inset
                    labels: screen.labels
                    emptyText: labels.projectChoose
                    busy: screen.session.directory.busy || screen.session.detail.busy
                    failure: screen.session.failure || screen.session.listFailure
                }
                DeskButton {
                    visible: !!screen.session.failure
                    Layout.alignment: Qt.AlignHCenter
                    text: screen.labels.retry
                    symbol: "refresh"
                    onClicked: screen.session.select(screen.session.selected, screen.session.opened)
                }
                Item { Layout.fillHeight: true }
            }

            Loader {
                id: content
                active: screen.session.ready
                visible: active
                Layout.fillWidth: true
                Layout.fillHeight: true
                Layout.minimumWidth: 0
                Layout.minimumHeight: 0
                sourceComponent: [copies, passport, links, factory][screen.session.tab]
            }
            Separator {
                visible: screen.session.dirty
                Layout.fillWidth: true
            }
            RowLayout {
                visible: screen.session.dirty
                Layout.fillWidth: true
                Layout.leftMargin: screen.inset
                Layout.rightMargin: screen.inset
                Layout.preferredHeight: Skin.sizes.heading
                spacing: Skin.space.md
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    color: screen.form.error ? Skin.colors.warn : Skin.colors.muted
                    text: screen.session.writing ? screen.labels.projectSaving
                        : screen.form.error ? screen.labels[screen.form.error] : screen.labels.projectPending
                    font.pixelSize: Skin.text.caption
                    wrapMode: Text.Wrap
                    maximumLineCount: 2
                }
                DeskButton {
                    objectName: "project-revert"
                    enabled: !screen.session.writing
                    flatStyle: true
                    text: screen.labels.cancel
                    onClicked: screen.session.revert()
                }
                DeskButton {
                    objectName: "project-save"
                    enabled: screen.session.writable && !screen.form.error
                    text: screen.form.creating ? screen.labels.boardCreate : screen.labels.editorSave
                    symbol: screen.tiny ? "" : "save"
                    primary: true
                    onClicked: screen.session.save()
                }
            }
        }
    }
    Component {
        id: copies
        WorkingCopies { page: screen }
    }
    Component {
        id: passport
        Passport { page: screen }
    }
    Component {
        id: links
        Links { page: screen }
    }
    Component {
        id: factory
        Factory { page: screen }
    }

    ProjectActions {
        id: actions
        page: screen
    }
    RepoEditor {
        id: repoEditor
        page: screen
    }
    ConfigEditor {
        id: configEditor
        page: screen
    }
}
