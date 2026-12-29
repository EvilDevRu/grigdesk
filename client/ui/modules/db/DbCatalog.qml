pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: page
    required property var pane
    readonly property var db: pane.db
    readonly property var labels: pane.labels
    readonly property string filter: pane.search.trim().toLowerCase()
    readonly property var entries: collect()
    readonly property string current: pane.host.context.project

    spacing: Skin.space.md

    function back() {
        return picker.back()
    }

    function toggle(projectId) {
        const hidden = pane.collapsed

        pane.collapsed = hidden.includes(projectId)
            ? hidden.filter(id => id !== projectId) : hidden.concat(projectId)
    }

    function matches(item) {
        const words = [db.project(item.projectId), item.projectId, item.label, item.engine,
            item.database, item.host, item.user, item.prod ? "prod" : ""]

        return words.join(" ").toLowerCase().includes(filter)
    }

    /**
     * Непустую группу проекта чата выводим первой. Сессии привязываем
     * к их собственному проекту даже при переносе или удалении профиля.
     * При поиске по адресу показываем сессии с проверенной целью входа.
     */
    function collect() {
        const profiles = picker.profile ? [] : filter ? db.profiles.filter(matches) : db.profiles
        const sessions = picker.profile ? picker.choices : !filter ? db.sessions
            : db.sessions.filter(s => matches(s) || profiles.some(p => db.belongsTo(s, p)))
        const rows = []

        for (const group of picker.groupByProject(sessions.concat(profiles), current)) {
            group.forEach((item, index) => rows.push({
                item,
                first: index === 0,
                count: group.length,
                section: index === 0 ? !!item.profileId : !item.profileId && !!group[index - 1].profileId
            }))
        }

        return rows
    }

    RowLayout {
        spacing: Skin.space.sm
        SessionPicker {
            id: picker
            objectName: "db-all-profiles"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: page.labels.dbAllProfiles
            runtime: page.db
            onNewSession: profile => page.pane.connectProfile(profile)
            onPicked: session => page.pane.selectSession(session.id)
        }
        Search {
            objectName: "dock-search"
            visible: !picker.profile
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: page.pane.search
            placeholderText: page.labels.dbSearch
            clearLabel: page.labels.clear
            onTextChanged: page.pane.search = text
        }
        DeskButton {
            objectName: "db-new"
            visible: !picker.profile
            symbol: "plus"
            selected: true
            description: page.labels.dbNew
            enabled: page.db.loaded && !!page.db.engines.length
            onClicked: page.pane.edit(null)
        }
    }

    ListView {
        id: list
        objectName: "dock-list"
        Layout.fillWidth: true
        Layout.fillHeight: true
        boundsBehavior: Flickable.StopAtBounds
        clip: true
        model: page.entries
        ScrollBar.vertical: ScrollBar {}
        delegate: Column {
            id: row
            required property var modelData
            required property int index
            readonly property var entry: modelData.item
            readonly property bool session: !!entry.profileId
            readonly property bool foldable: !picker.profile && !page.filter
            readonly property bool folded: foldable && page.pane.collapsed.includes(entry.projectId)
            width: list.width - Skin.space.tiny
            Item {
                visible: row.index > 0 && row.modelData.first
                width: parent.width
                height: Skin.space.md
            }
            Loader {
                active: row.modelData.first
                visible: active
                width: parent.width
                sourceComponent: ConnectionGroup {
                    objectName: "db-group-" + projectId
                    projectId: row.entry.projectId
                    projectIcon: page.pane.host.context.catalog.project(projectId)?.icon || ""
                    title: page.db.project(projectId)
                    currentLabel: projectId === page.current ? page.labels.sshCurrent : ""
                    count: row.modelData.count
                    collapsed: row.folded
                    enabled: row.foldable
                    onClicked: page.toggle(projectId)
                }
            }
            DbLabel {
                height: Skin.sizes.group
                width: parent.width
                text: row.session ? page.labels.dbSessions : page.labels.dbProfiles
                visible: !row.folded && row.modelData.section
            }
            DbCard {
                objectName: "db-entry-" + row.index
                visible: !row.folded
                grouped: true
                entry: row.entry
                db: page.db
                width: parent.width
                editable: !row.session
                connected: !row.session && picker.forProfile(row.entry).length > 0
                onNewSession: page.pane.connectProfile(row.entry)
                onEdit: page.pane.edit(row.entry)
                onClicked: {
                    if (row.session) {
                        page.pane.selectSession(entry.id)
                    } else {
                        picker.choose(entry)
                    }
                }
            }
        }
        StateMessage {
            anchors.centerIn: parent
            width: parent.width
            visible: !list.count && !page.db.error
            labels: page.labels
            busy: page.db.busy
            filtered: !!page.pane.search
            emptyText: page.labels.dbNoProfiles
        }
    }
    Separator {
        Layout.fillWidth: true
    }
    DeskButton {
        objectName: "db-drivers"
        Layout.fillWidth: true
        symbol: "cube"
        text: page.labels.dbDrivers
        ink: Skin.colors.accent
        alignLeft: true
        flatStyle: true
        onClicked: page.pane.drivers()
    }
}
