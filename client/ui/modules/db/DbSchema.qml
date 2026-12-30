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
    readonly property var visibleTables: grouped(false)
    readonly property var visibleViews: grouped(true)
    readonly property var sorted: visibleTables.concat(visibleViews)
    property bool tablesOpen: true
    property bool viewsOpen: true
    readonly property int viewCount: objects.filter(name => db.views.includes(name)).length
    readonly property int tableCount: objects.length - viewCount

    // Закреплённые объекты остаются в собственной группе. Поиск временно
    // раскрывает совпадения и сохраняет исходное состояние обеих групп.
    function grouped(views) {
        if (!needle && !(views ? viewsOpen : tablesOpen)) {
            return []
        }
        const names = objects.filter(name => db.views.includes(name) === views)
        return names.filter(name => pinned.includes(name))
            .concat(names.filter(name => !pinned.includes(name)))
    }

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
    RowLayout {
        Layout.fillWidth: true
        visible: !!schema.db.databaseName
        Glyph {
            name: "db"
            size: Skin.sizes.iconDetail
            ink: Skin.colors.accent
        }
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: schema.db.databaseName
            font.weight: Skin.text.strong
        }
    }
    component Group: DeskButton {
        id: group
        required property bool views
        readonly property bool open: views ? schema.viewsOpen : schema.tablesOpen
        readonly property string title: views ? schema.labels.dbViews
            : schema.keys ? schema.labels.dbKeys : schema.labels.dbTables
        objectName: views ? "db-group-views" : "db-group-tables"
        width: tables.width - Skin.space.tiny
        flatStyle: true
        alignLeft: true
        font.pixelSize: Skin.text.caption
        symbol: group.open || schema.needle ? "down" : "right"
        text: group.title + " · " + (views ? schema.viewCount : schema.tableCount)
        enabled: !schema.needle
        onClicked: {
            if (group.views) {
                schema.viewsOpen = !schema.viewsOpen
            } else {
                schema.tablesOpen = !schema.tablesOpen
            }
        }
    }

    ListView {
        id: tables
        objectName: "db-tables"
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumHeight: 0
        clip: true
        model: schema.sorted.length + (schema.db.views.length ? 1 : 0)
        header: Group { views: false }
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: ScrollBar {}
        delegate: Item {
            id: row
            required property int index
            readonly property bool group: !!schema.db.views.length && index === schema.visibleTables.length
            readonly property int number: index > schema.visibleTables.length ? index - 1 : index
            readonly property string modelData: group ? "" : schema.sorted[number] || ""
            readonly property bool pinned: schema.pinned.includes(modelData)
            width: tables.width - Skin.space.tiny
            height: Skin.sizes.button
            Loader {
                active: row.group
                sourceComponent: Group { views: true }
            }
            RowLayout {
                visible: !row.group
                anchors.fill: parent
                anchors.leftMargin: Skin.space.lg
                spacing: Skin.space.tiny
                DeskButton {
                    objectName: row.group ? "" : "db-table-" + row.number
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    alignLeft: true
                    flatStyle: true
                    selected: schema.db.table === row.modelData
                    symbol: schema.keys ? "key" : schema.db.views.includes(row.modelData)
                        ? "layers" : "tableGrid"
                    text: row.modelData
                    ink: selected || row.pinned ? Skin.colors.accent : Skin.colors.ink
                    onClicked: schema.db.tabs.openTable(row.modelData)
                }
                DeskButton {
                    flatStyle: true
                    symbol: "pin"
                    selected: row.pinned
                    description: row.pinned ? schema.labels.unpin : schema.labels.pin
                    onClicked: schema.pin(row.modelData)
                }
            }
        }
        StateMessage {
            anchors.centerIn: parent
            width: parent.width
            visible: !schema.objects.length && (schema.tablesOpen || !!schema.needle)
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
