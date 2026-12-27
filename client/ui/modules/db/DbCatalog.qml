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
    readonly property var entries: picker.profile ? picker.choices : collect()

    spacing: Skin.space.md

    function back() {
        return picker.back()
    }

    function matches(item) {
        const words = [db.project(item.projectId), item.projectId, item.label, item.engine,
            item.database, item.host, item.user, item.prod ? "prod" : ""]
        return words.join(" ").toLowerCase().includes(filter)
    }

    /**
     * Адрес и имя базы приходят только с профилем. При поиске по этим
     * полям оставляем видимыми и его сессии, в том числе повторные.
     */
    function collect() {
        if (!filter) {
            return db.sessions.concat(db.profiles)
        }

        const profiles = db.profiles.filter(matches)
        const live = db.sessions.filter(s => matches(s) || profiles.some(p => db.belongsTo(s, p)))
        return live.concat(profiles)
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
            readonly property bool session: !!modelData.profileId
            width: list.width - Skin.space.tiny
            DbLabel {
                height: Skin.sizes.group
                width: parent.width
                text: row.session ? page.labels.dbSessions : page.labels.dbProfiles
                visible: !row.index || (!row.session && !!page.entries[row.index - 1]?.profileId)
            }
            DbCard {
                objectName: "db-entry-" + row.index
                entry: row.modelData
                db: page.db
                width: parent.width
                editable: !row.session
                connected: !row.session && picker.forProfile(row.modelData).length > 0
                onNewSession: page.pane.connectProfile(row.modelData)
                onEdit: page.pane.edit(row.modelData)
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
