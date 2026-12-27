pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

ColumnLayout {
    id: directory
    required property var pane
    readonly property var labels: pane.labels
    readonly property var ssh: pane.ssh
    readonly property var rows: collect()
    readonly property string current: pane.host.context.project
    readonly property string filter: search.text.trim().toLowerCase()
    readonly property string problem: ssh.failure || (!ssh.selected && !ssh.target ? ssh.issue : "")

    spacing: Skin.space.md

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
     * Открытые сессии отделены от сохранённых профилей. Профили текущего
     * проекта идут первыми. Поиск сохраняет заголовок каждой непустой группы.
     */
    function collect() {
        const live = picker.profile ? picker.choices : ssh.sessions.filter(matches)
        const rows = live.map((item, index) => ({
            item: item,
            live: true,
            heading: index === 0,
            count: live.length
        }))
        if (picker.profile) {
            return rows
        }

        const groups = new Map()
        groups.set(current, [])
        for (const profile of ssh.profiles.filter(matches)) {
            const id = profile.projectId
            if (!groups.has(id)) {
                groups.set(id, [])
            }
            groups.get(id).push(profile)
        }
        for (const group of groups.values()) {
            group.forEach((item, i) => rows.push({item: item, live: false, heading: i === 0}))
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
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: directory.pane.memory.search || ""
            placeholderText: directory.labels.sshSearch
            clearLabel: directory.labels.clear
            onTextEdited: directory.ssh.cancelLogin()
            onCleared: directory.ssh.cancelLogin()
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

    Notice {
        Layout.fillWidth: true
        Layout.leftMargin: Skin.space.md
        Layout.rightMargin: Skin.space.md
        visible: !!directory.ssh.proposal && !directory.ssh.recipient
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
            anchors.centerIn: parent
            width: parent.width - Skin.space.section
            visible: !list.count && !directory.problem
            busy: directory.ssh.loading
            labels: directory.labels
            filtered: !!directory.filter
            emptyText: directory.labels.sshEmpty
        }
        delegate: Column {
            id: entry
            required property var modelData
            required property int index
            readonly property var record: modelData.item
            readonly property bool live: modelData.live
            readonly property bool expanded: !live && directory.ssh.target?.id === record.id
            readonly property bool selected: live ? directory.ssh.selected?.id === record.id : expanded

            width: list.width
            onHeightChanged: {
                if (expanded) {
                    Qt.callLater(directory.reveal)
                }
            }

            Separator {
                visible: entry.modelData.heading && !entry.live && entry.index > 0
                x: Skin.space.sidebar
                width: parent.width - 2 * x
            }
            RowLayout {
                visible: entry.modelData.heading
                x: Skin.space.sidebar
                width: parent.width - 2 * x
                height: Skin.sizes.panelGroup
                spacing: Skin.space.md
                Avatar {
                    visible: !entry.live
                    project: entry.record.projectId
                    title: directory.pane.project(project)
                    size: Skin.sizes.avatarGroup
                }
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: entry.live ? directory.labels.sshSessions.toUpperCase()
                        + "   " + entry.modelData.count : directory.pane.project(entry.record.projectId)
                    font.weight: Skin.text.strong
                    font.pixelSize: entry.live ? Skin.text.meta : Skin.text.body
                    font.letterSpacing: entry.live ? Skin.text.tracking : 0
                    color: entry.live ? Skin.colors.muted : Skin.colors.soft
                }
                Caption {
                    visible: !entry.live && directory.current === entry.record.projectId
                    text: directory.labels.sshCurrent
                    font.pixelSize: Skin.text.meta
                    color: Skin.colors.muted
                }
            }
            SshRow {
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
        }
    }
}
