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
    readonly property var entries: db.sessions.concat(db.profiles).filter(item =>
        [db.project(item.projectId), item.label, item.engine, item.database || "", item.prod ? "prod" : ""]
            .join(" ").toLowerCase().includes(pane.search.trim().toLowerCase()))

    spacing: Skin.space.md

    RowLayout {
        spacing: Skin.space.sm
        Search {
            objectName: "dock-search"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: page.pane.search
            placeholderText: page.labels.dbSearch
            clearLabel: page.labels.clear
            onTextChanged: page.pane.search = text
        }
        DeskButton {
            objectName: "db-new"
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
                onEdit: page.pane.edit(row.modelData)
                onClicked: {
                    if (row.session) {
                        page.pane.selectSession(entry.id)
                    } else {
                        page.pane.connectProfile(entry)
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
