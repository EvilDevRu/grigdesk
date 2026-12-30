pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

ColumnLayout {
    id: options
    required property var db
    readonly property var tabs: db.tabs
    readonly property var labels: db.labels
    readonly property var capabilities: db.engine(db.session?.engine)?.capabilities
    readonly property var parts: capabilities?.metadata || []
    readonly property bool tables: capabilities?.browse === "tables"
    readonly property bool narrow: width < Skin.limits.dbFilters
    readonly property var sections: [
        {
            id: "structure",
            label: parts.includes("columns") ? "DESCRIBE" : labels.dbColumns
        },
        {
            id: "columns",
            label: labels.dbColumns
        },
        {
            id: "indexes",
            label: labels.dbIndexes
        },
        {
            id: "relations",
            label: labels.dbRelations
        },
        {
            id: "ddl",
            label: labels.dbDdl
        }
    ]

    Layout.fillWidth: true
    Layout.minimumWidth: 0
    spacing: Skin.space.xs
    enabled: !tabs.locked

    /**
     * Изменение представления никогда не отправляет черновик консоли.
     * Режимы, зависящие от расширений драйвера, запрашиваем отдельно.
     */
    function choose(mode) {
        if (mode === db.mode && db.result) {
            return
        }
        if (mode === "data" && tables) {
            db.preparePage(tabs.condition, tabs.limit, tabs.offset)
        } else if (mode === "data") {
            db.run(mode, db.table)
        } else if (mode === "structure") {
            db.run("structure", db.table)
        } else {
            db.describe(mode)
        }
    }

    RowLayout {
        Layout.fillWidth: true
        spacing: Skin.space.tiny
        Repeater {
            model: [
                {
                    id: "structure",
                    label: options.tables ? options.labels.dbProperties : options.labels.dbStructure
                },
                {
                    id: "data",
                    label: options.labels.dbRows
                },
                {
                    id: "diagram",
                    label: options.labels.dbDiagram
                }
            ]
            delegate: DeskButton {
                required property var modelData
                objectName: "db-mode-" + modelData.id
                visible: modelData.id !== "diagram" || options.parts.includes("relations")
                selected: modelData.id === "structure" ? options.tabs.properties
                    : options.db.mode === modelData.id
                tabStyle: true
                flatStyle: true
                font.pixelSize: options.narrow ? Skin.text.caption : Skin.text.body
                text: modelData.id === "diagram" && options.narrow ? "" : modelData.label
                symbol: modelData.id === "diagram" && options.narrow ? "network" : ""
                description: modelData.label
                onClicked: options.choose(modelData.id)
            }
        }
        Item {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
        }
        DeskButton {
            objectName: "db-open-sql"
            visible: options.tables && !!options.db.preview && ["data","structure"].includes(options.db.mode)
            text: options.narrow ? "" : options.labels.dbOpenSql
            symbol: "code"
            description: options.labels.dbOpenSql
            ink: Skin.colors.accent
            onClicked: options.tabs.openSql(true)
        }
    }
    Choice {
        objectName: "db-property-picker"
        visible: options.tabs.properties && options.narrow && !!options.parts.length
        Layout.fillWidth: true
        label: options.labels.dbProperties
        value: options.db.mode
        items: options.sections.filter(item => item.id === "structure" || options.parts.includes(item.id))
        onPicked: id => options.choose(id)
    }
    RowLayout {
        visible: options.tabs.properties && !options.narrow && !!options.parts.length
        spacing: Skin.space.xs
        Repeater {
            model: options.sections
            delegate: DeskButton {
                required property var modelData
                objectName: "db-section-" + modelData.id
                visible: modelData.id === "structure" || options.parts.includes(modelData.id)
                text: modelData.label
                selected: options.db.mode === modelData.id
                flatStyle: true
                font.pixelSize: Skin.text.caption
                onClicked: options.choose(modelData.id)
            }
        }
    }
}
