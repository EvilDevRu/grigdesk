pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: schema
    required property var pane
    required property bool keys
    required property bool split
    required property string commandLabel
    readonly property var db: pane.db
    readonly property var labels: pane.labels
    readonly property string pinKey: "profile:" + (db.session?.profileId || "")
    readonly property var pinned: pane.pins[pinKey] || []
    readonly property string needle: pane.filter.trim().toLowerCase()
    readonly property var objects: db.objects.filter(name => name.toLowerCase().includes(needle))
    readonly property var sorted: objects.filter(name => pinned.includes(name))
        .concat(objects.filter(name => !pinned.includes(name)))

    signal edit()

    objectName: "db-schema"
    spacing: Skin.space.sm

    // Закрепление хранит только имена объектов, отдельно для каждого профиля.
    // Снимка строк или SQL в постоянных настройках нет.
    function pin(name) {
        const next = Object.assign({}, pane.pins)
        next[pinKey] = pinned.includes(name) ? pinned.filter(item => item !== name)
            : pinned.concat([name])
        pane.pins = next
    }

    RowLayout {
        spacing: Skin.space.sm
        Search {
            objectName: "db-filter"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            placeholderText: schema.keys ? schema.labels.dbFindKey : schema.labels.dbFindTable
            text: schema.pane.filter
            clearLabel: schema.labels.clear
            onTextChanged: schema.pane.filter = text
        }
        DeskButton {
            objectName: "db-console"
            visible: !schema.split
            symbol: "code"
            selected: true
            text: schema.commandLabel
            onClicked: schema.edit()
        }
    }
    DbLabel {
        text: (schema.keys ? schema.labels.dbKeys : schema.labels.dbTables) + "  ·  " + schema.sorted.length
    }
    ListView {
        id: tables
        objectName: "db-tables"
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumHeight: 0
        clip: true
        model: schema.sorted
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: ScrollBar {}
        delegate: RowLayout {
            id: row
            required property string modelData
            required property int index
            readonly property bool pinned: schema.pinned.includes(modelData)
            spacing: Skin.space.tiny
            width: tables.width - Skin.space.tiny
            height: Skin.sizes.shortRow
            DeskButton {
                objectName: "db-table-" + row.index
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                alignLeft: true
                flatStyle: true
                selected: schema.db.table === row.modelData
                symbol: schema.keys ? "key" : "tableGrid"
                text: row.modelData
                ink: selected || row.pinned ? Skin.colors.accent : Skin.colors.ink
                onClicked: schema.db.run("data", row.modelData)
            }
            DeskButton {
                flatStyle: true
                symbol: "pin"
                selected: row.pinned
                description: row.pinned ? schema.labels.unpin : schema.labels.pin
                onClicked: schema.pin(row.modelData)
            }
        }
        StateMessage {
            anchors.centerIn: parent
            width: parent.width
            visible: !tables.count
            labels: schema.labels
            busy: schema.db.busy
            filtered: !!schema.pane.filter
        }
    }
    DbText {
        visible: schema.db.partial
        text: schema.labels.dbTruncated
    }
}
