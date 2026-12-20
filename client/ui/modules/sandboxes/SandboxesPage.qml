pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Rectangle {
    id: root
    objectName: "sandboxesPage"
    required property var host
    required property var memory
    required property string page
    readonly property var desk: host.nav.desk
    readonly property var labels: desk.labels
    readonly property var session: desk.sandboxes
    readonly property alias view: projection
    readonly property alias form: prompt
    readonly property var dialog: prompt.visible ? prompt : null
    readonly property bool split: width >= Skin.limits.sandboxSplit
    readonly property bool detailOnly: !split && detail && !!view.current
    readonly property bool small: width < Skin.limits.phone
    property bool detail: !!memory.detail
    property string notice: ""
    property bool mounted: false
    color: Skin.colors.base

    SandboxModel {
        id: projection
        session: root.session
        catalog: root.host.context.catalog
        search: root.memory.search || ""
        project: root.memory.project || ""
        filter: root.memory.filter || ""
        selected: root.memory.selected || ""
        recent: !!root.memory.recent
    }

    /**
     * На телефоне возвращаемся через карточку и список недавних заданий.
     * Общий обработчик окна закрывает раздел только с основного списка.
     */
    function goBack() {
        if (detailOnly) {
            detail = false
            return true
        }
        if (view.recent) {
            switchList()
            return true
        }
        return false
    }

    function select(row) {
        view.selected = row.key
        detail = true
    }

    function switchList() {
        view.recent = !view.recent
        detail = false
    }

    /**
     * Переход из шапки должен показать именно текущее задание. Предыдущий
     * поиск и фильтры могли скрыть выданный сервером автоматический номер.
     */
    function reveal(task) {
        view.now = Date.now()
        const row = view.rows.find(r => r.task === task && !!r.job)
        if (!row) {
            return
        }
        view.reset()
        view.recent = row.history
        select(row)
        Qt.callLater(library.scrollToSelection)
    }

    function openLink(url) {
        if (!host.reader.openWebLink(url)) {
            notice = labels.sandboxOpenError
        }
    }

    /**
     * Сохраняем номер, а не позицию в сортировке. Завершившийся снос
     * или неудачный подъём оставляет выбранный журнал в недавних заданиях.
     */
    function settle() {
        const row = view.rows.find(r => r.key === view.selected)
        if (row && row.history !== view.recent && detail) {
            view.recent = row.history
        }
        if (session.focusTask) {
            reveal(session.focusTask)
            session.focusTask = ""
        }
    }

    Component.onCompleted: {
        mounted = true
        session.attach(true)
        Qt.callLater(library.restore)
    }
    Connections {
        target: root.host
        /**
         * Сохраняем фильтры и позицию на время выгрузки панели.
         * Сетевыми запросами к работающему стенду продолжит управлять окно.
         */
        function onLeaving() {
            root.mounted = false
            root.memory.search = projection.search
            root.memory.project = projection.project
            root.memory.filter = projection.filter
            root.memory.selected = projection.selected
            root.memory.recent = projection.recent
            root.memory.detail = root.detail
            root.memory.anchor = library.position()
            root.session.attach(false)
        }
    }
    Connections {
        target: root.session
        function onReveal(task) {
            root.reveal(task)
        }
        function onRefreshed() {
            projection.now = Date.now()
            root.settle()
        }
        /**
         * Автоматический номер становится известен после создания задания.
         * При отказе оставляем открытым диалог с заполненными полями.
         */
        function onFinished(reply) {
            if (reply.job) {
                prompt.close()
                root.reveal(reply.job.task)
            } else if (!prompt.visible && reply.error !== "access") {
                root.notice = root.labels[reply.error] || root.labels.invalid
            }
        }
        function onFailureChanged() {
            if (root.session.failure === "access") {
                prompt.close()
            }
        }
    }
    Shortcut {
        sequences: Commands.find
        enabled: root.mounted && !root.desk.dialogOpen && !root.host.nav.cover
        onActivated: {
            root.detail = false
            library.focusSearch()
        }
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        RowLayout {
            Layout.fillWidth: true
            Layout.preferredHeight: Skin.sizes.heading
            Layout.leftMargin: root.small ? Skin.space.md : Skin.space.xxl
            Layout.rightMargin: Math.max(Skin.space.md, root.host.frameInset)
            spacing: root.small ? Skin.space.xs : Skin.space.md
            DeskButton {
                objectName: "section-back"
                visible: root.detailOnly
                symbol: "back"
                flatStyle: true
                description: root.labels.panelBack
                onClicked: root.goBack()
            }
            Glyph {
                visible: !root.detailOnly && (!root.small || root.width >= Skin.limits.form)
                name: "sandboxes"
                size: Skin.sizes.iconTitle
                ink: Skin.colors.accent
            }
            Caption {
                Layout.minimumWidth: 0
                text: root.detailOnly ? "#" + (projection.current?.task || "") : root.labels.sandboxes
                font.pixelSize: root.small ? Skin.text.title : Skin.text.pageTitle
                font.weight: Skin.text.bold
            }
            Rectangle {
                visible: !root.small && !!root.session.data
                implicitWidth: count.implicitWidth + Skin.space.panel
                implicitHeight: Skin.sizes.avatarGroup
                color: Skin.colors.hover
                radius: Skin.radius.badge
                Caption {
                    id: count
                    anchors.centerIn: parent
                    text: projection.stands.length
                    font.weight: Skin.text.strong
                    color: Skin.colors.soft
                }
            }
            Item {
                Layout.fillWidth: true
            }
            Caption {
                visible: root.split && root.session.updated > 0
                text: root.labels.sandboxUpdated.replace("{time}", Format.time(root.session.updated))
                color: Skin.colors.muted
                font.pixelSize: Skin.text.caption
            }
            DeskButton {
                objectName: "section-refresh"
                flatStyle: true
                symbol: "refresh"
                description: root.labels.reload
                enabled: !root.session.fetching && !root.session.pending
                onClicked: root.session.refresh(true)
            }
            DeskButton {
                objectName: "sandbox-new"
                primary: true
                text: root.small ? "" : root.labels.sandboxRaise
                description: root.labels.sandboxRaise
                symbol: "plus"
                enabled: root.session.writable && projection.allowed.length > 0
                onClicked: prompt.raise()
            }
            PanelActions {
                host: root.host
            }
        }
        Separator {
            Layout.fillWidth: true
        }
        Notice {
            Layout.fillWidth: true
            Layout.margins: Skin.space.md
            visible: !!root.notice
            message: root.notice
            closeLabel: root.labels.close
            onDismiss: root.notice = ""
        }
        Caption {
            Layout.fillWidth: true
            Layout.margins: Skin.space.lg
            visible: !!root.session.failure && !!root.session.data
            color: Skin.colors.warn
            text: (root.labels[root.session.failure] || root.labels.invalid) + " " + root.labels.sandboxStale
            wrapMode: Text.Wrap
            elide: Text.ElideNone
        }
        RowLayout {
            Layout.fillHeight: true
            Layout.fillWidth: true
            spacing: 0

            StandLibrary {
                id: library
                visible: !root.detailOnly
                Layout.fillHeight: true
                Layout.fillWidth: !root.split
                Layout.preferredWidth: root.split ? Math.max(Skin.sizes.sandboxMinList,
                    Math.min(Skin.sizes.sandboxList, root.width * 0.324)) : 0
                pane: root
            }
            Separator {
                visible: root.split
                Layout.fillHeight: true
                vertical: true
            }
            Item {
                Layout.fillWidth: true
                Layout.fillHeight: true
                visible: root.split || root.detailOnly
                clip: true
                Loader {
                    anchors.fill: parent
                    active: !!projection.current && parent.visible
                    sourceComponent: StandDetails {
                        pane: root
                        row: projection.current
                    }
                }
                StateMessage {
                    anchors.centerIn: parent
                    width: parent.width - Skin.space.gutter
                    visible: !projection.current
                    labels: root.labels
                    emptyText: root.labels.sandboxSelect
                    failure: root.session.failure
                    busy: !root.session.data && root.session.fetching
                }
            }
        }
    }
    StandForm {
        id: prompt
        pane: root
    }
}
