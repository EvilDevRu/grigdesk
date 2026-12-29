pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: directory

    required property var pane

    property var collapsed: pane.memory.collapsed || []
    property bool sessionsTab: !!pane.memory.sessionsTab

    readonly property var labels: pane.labels
    readonly property var ssh: pane.ssh
    readonly property string current: pane.host.context.project
    readonly property string filter: search.text.trim().toLowerCase()
    readonly property var profiles: filter ? ssh.profiles.filter(matches) : ssh.profiles
    readonly property var sessions: filter ? ssh.sessions.filter(matches) : ssh.sessions
    readonly property var rows: collect()
    readonly property bool canSwitch: !ssh.busy || ssh.probing
    readonly property string pasteTab: !ssh.proposal || ssh.live || ssh.recipient ? ""
        : ssh.sessions.length ? "sessions" : "servers"
    readonly property string problem: ssh.failure || (!ssh.selected && !ssh.target ? ssh.issue : "")

    spacing: Skin.space.md

    // Вставка из чата может прийти до первого снимка каталога. Пока сессий
    // нет, предлагаем вход. Обновление списка не прерывает начатый вход.
    onPasteTabChanged: {
        if (pasteTab && !ssh.target && !picker.profile) {
            sessionsTab = pasteTab === "sessions"
            showAll()
        }
    }

    function matches(item) {
        const words = [item.label, pane.address(item), item.projectId,
            pane.project(item.projectId), item.role]

        return words.join(" ").toLowerCase().includes(filter)
    }

    function back() {
        return picker.back()
    }

    function showAll() {
        picker.back()
        search.clear()
        list.positionViewAtBeginning()
    }

    /**
     * Уход со вкладки закрывает форму и отменяет только проверку ключа.
     * Во время записи решения или входа вкладки заблокированы.
     */
    function switchTab(live) {
        if (!canSwitch || sessionsTab === live) {
            return
        }

        if (ssh.target) {
            ssh.cancelLogin()
        }

        sessionsTab = live
        list.positionViewAtBeginning()
    }

    /**
     * Сворачивание не пересобирает модель и не сбрасывает форму в соседней группе.
     * Проверку ключа внутри скрываемой группы отменяем как при закрытии строки.
     */
    function toggle(projectId) {
        if (ssh.target?.projectId === projectId) {
            ssh.cancelLogin()
        }

        collapsed = collapsed.includes(projectId)
            ? collapsed.filter(id => id !== projectId) : collapsed.concat(projectId)
    }

    /**
     * Выбор из нескольких входов одного сервера остаётся вложенным списком.
     * На общей вкладке сессий заголовок и счётчик уже есть в ряду вкладок.
     */
    function collect() {
        if (picker.profile || sessionsTab) {
            const live = picker.profile ? picker.choices : sessions

            return live.map((item, index) => ({
                item,
                live: true,
                heading: !!picker.profile && index === 0,
                count: live.length
            }))
        }

        const rows = []

        for (const group of picker.groupByProject(profiles, current)) {
            group.forEach((item, index) => rows.push({
                item,
                live: false,
                heading: index === 0,
                count: group.length
            }))
        }

        return rows
    }

    /**
     * Учитываем высоту раскрытой формы, чтобы отпечатки и кнопка входа
     * оставались доступны после ответа сервера и на небольшом экране.
     */
    function reveal() {
        if (!ssh.target) {
            return
        }

        const index = rows.findIndex(row => !row.live && row.item.id === ssh.target.id)

        if (index >= 0) {
            list.forceLayout()
            list.positionViewAtIndex(index, ListView.Contain)
        }
    }

    RowLayout {
        Layout.fillWidth: true
        Layout.topMargin: Skin.space.headerGap
        Layout.leftMargin: Skin.space.pageInset
        Layout.rightMargin: Skin.space.md
        spacing: Skin.space.xs
        SessionPicker {
            id: picker
            objectName: "ssh-all-servers"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: directory.labels.sshAllServers
            runtime: directory.ssh
            onNewSession: profile => directory.ssh.probe(profile)
            onPicked: session => directory.ssh.show(session)
        }
        Search {
            id: search
            objectName: "dock-search"
            visible: !picker.profile
            enabled: directory.canSwitch
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            implicitWidth: Skin.sizes.choiceWidth
            text: directory.pane.memory.search || ""
            fullHint: directory.labels.sshSearch
            shortHint: directory.labels.searchRows
            clearLabel: directory.labels.clear
            onTextChanged: directory.ssh.cancelLogin()
        }
        DeskButton {
            objectName: "dock-refresh"
            symbol: "refresh"
            flatStyle: true
            enabled: !directory.ssh.loading && !directory.ssh.busy
            description: directory.labels.reload
            onClicked: directory.ssh.refresh()
        }
    }

    ColumnLayout {
        visible: !picker.profile
        Layout.fillWidth: true
        spacing: 0

        RowLayout {
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.pageInset - Skin.space.md
            Layout.rightMargin: Skin.space.md
            spacing: Skin.space.xs
            enabled: directory.canSwitch
            opacity: enabled ? 1 : Skin.sizes.disabled
            Accessible.role: Accessible.PageTabList

            ListTab {
                objectName: "ssh-servers-tab"
                Layout.minimumWidth: 0
                KeyNavigation.right: sessionsButton
                compact: true
                title: directory.labels.sshServersTab
                number: directory.profiles.length
                chosen: !directory.sessionsTab
                onClicked: directory.switchTab(false)
            }
            ListTab {
                id: sessionsButton
                objectName: "ssh-sessions-tab"
                Layout.minimumWidth: 0
                compact: true
                title: directory.labels.sshSessionsTab
                number: directory.sessions.length
                chosen: directory.sessionsTab
                onClicked: directory.switchTab(true)
            }
            Item {
                Layout.fillWidth: true
            }
        }
        Separator {
            Layout.fillWidth: true
        }
    }
    Notice {
        Layout.fillWidth: true
        Layout.leftMargin: Skin.space.md
        Layout.rightMargin: Skin.space.md
        visible: !!directory.pasteTab
        message: directory.labels.sshChoose
        tone: Skin.colors.accent
        closeLabel: directory.labels.cancel
        onDismiss: directory.ssh.dismiss()
    }
    StateMessage {
        Layout.fillWidth: true
        Layout.leftMargin: Skin.space.lg
        Layout.rightMargin: Skin.space.lg
        visible: !!directory.problem
        failure: directory.problem
        labels: directory.labels
    }
    ListView {
        id: list
        objectName: "dock-list"
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumHeight: 0
        clip: true
        model: directory.rows
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: ScrollBar {}
        StateMessage {
            objectName: "ssh-empty"
            anchors.centerIn: parent
            width: parent.width - Skin.space.section
            visible: !list.count && !directory.problem
            busy: directory.ssh.loading
            labels: directory.labels
            filtered: !!directory.filter
            emptyText: directory.sessionsTab ? directory.labels.sshNoSessions : directory.labels.sshEmpty
        }
        delegate: Column {
            id: entry
            required property var modelData
            required property int index
            readonly property var record: modelData.item
            readonly property bool live: modelData.live
            readonly property bool collapsed: !live && !directory.filter
                && directory.collapsed.includes(record.projectId)
            readonly property bool expanded: !live && directory.ssh.target?.id === record.id
            readonly property bool selected: live ? directory.ssh.selected?.id === record.id : expanded

            width: list.width
            onHeightChanged: {
                if (expanded) {
                    Qt.callLater(directory.reveal)
                }
            }

            Item {
                visible: entry.index > 0 && (entry.live || entry.modelData.heading)
                width: parent.width
                height: entry.live ? Skin.space.xs : Skin.space.lg
            }
            Loader {
                active: entry.modelData.heading
                visible: active
                x: Skin.space.md
                width: parent.width - 2 * x
                sourceComponent: ConnectionGroup {
                    objectName: live ? "ssh-sessions" : "ssh-group-" + projectId
                    projectId: entry.live ? "" : entry.record.projectId
                    title: live ? directory.labels.sshSessions : directory.pane.project(projectId)
                    titleWidth: live ? -1 : server.nameWidth
                    projectIcon: directory.pane.catalog.project(projectId)?.icon || ""
                    currentLabel: !live && projectId === directory.current ? directory.labels.sshCurrent : ""
                    count: entry.modelData.count
                    collapsed: entry.collapsed
                    rightPadding: (Skin.sizes.button - Skin.sizes.iconSmall) / 2
                    enabled: !entry.live && !directory.filter && directory.canSwitch
                    onClicked: directory.toggle(projectId)
                }
            }
            SshRow {
                id: server
                visible: !entry.collapsed
                width: parent.width - 2 * x
                x: Skin.space.md
                pane: directory.pane
                record: entry.record
                live: entry.live
                selected: entry.selected
                connected: !entry.live && picker.forProfile(entry.record).length > 0
                onClicked: {
                    if (entry.live) {
                        directory.ssh.show(entry.record)
                        picker.back()
                    } else if (entry.expanded) {
                        directory.ssh.cancelLogin()
                    } else {
                        directory.ssh.cancelLogin()
                        picker.choose(entry.record)
                    }
                }
            }
            Loader {
                active: entry.expanded
                visible: active
                x: Skin.space.xl
                width: parent.width - x * 2
                sourceComponent: SshLogin {
                    pane: directory.pane
                    profile: entry.record
                }
            }
        }
    }
    Connections {
        target: directory.pane.host
        function onLeaving() {
            directory.pane.memory.search = search.text
            directory.pane.memory.sessionsTab = directory.sessionsTab
            directory.pane.memory.collapsed = directory.collapsed
        }
    }
}
