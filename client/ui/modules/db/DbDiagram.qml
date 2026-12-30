pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

ColumnLayout {
    id: graph
    required property var db
    readonly property var labels: db.labels
    readonly property bool compact: width < Skin.limits.dbToolbar
    readonly property var links: relationships(db.mode === "diagram" ? db.result : null)
    Layout.fillWidth: true
    Layout.fillHeight: true
    Layout.minimumWidth: 0

    /**
     * Одна линия соответствует одному ограничению. Составные ключи
     * сохраняют порядок колонок, пришедший из каталога сервера.
     */
    function relationships(result) {
        const all = new Map()
        const fields = result?.fields || []
        for (const row of result?.rows || []) {
            const from = row[fields.indexOf("sourceTable")]
            const to = row[fields.indexOf("targetTable")]
            const name = row[fields.indexOf("name")]
            if (!from || !to || !name) {
                continue
            }
            const key = JSON.stringify([from, to, name])
            if (!all.has(key)) {
                all.set(key, {
                    from: from,
                    to: to,
                    name: name,
                    left: [],
                    right: []
                })
            }
            const edge = all.get(key)
            edge.left.push(row[fields.indexOf("sourceColumn")])
            edge.right.push(row[fields.indexOf("targetColumn")])
        }
        return Array.from(all.values())
    }

    component Node: Rectangle {
        id: node
        required property string title
        required property var fields
        readonly property bool selected: title === graph.db.table
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        Layout.preferredWidth: 1
        color: selected ? Qt.alpha(Skin.colors.accent, 0.08) : Skin.colors.panel
        border.color: selected ? Skin.colors.accent : Skin.colors.line
        radius: Skin.radius.card
        implicitHeight: details.implicitHeight + Skin.space.md * 2

        ColumnLayout {
            id: details
            anchors.centerIn: parent
            width: parent.width - Skin.space.md * 2
            spacing: Skin.space.xs
            DeskButton {
                objectName: "db-node-" + node.title
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                symbol: "tableGrid"
                ink: node.selected ? Skin.colors.accent : Skin.colors.ink
                text: node.title
                alignLeft: true
                flatStyle: true
                onClicked: graph.db.tabs.openTable(node.title)
            }
            Separator {
                Layout.fillWidth: true
            }
            DbText {
                font.family: Skin.text.mono
                color: Skin.colors.ok
                text: node.fields.join("\n")
                Layout.leftMargin: Skin.space.sm
            }
        }
    }

    DbText {
        visible: !!graph.db.result
        text: !graph.links.length ? graph.labels.dbNoLinks : graph.labels.dbJoinHint
    }
    ListView {
        id: list
        objectName: "db-relationships"
        Layout.fillWidth: true
        Layout.fillHeight: true
        clip: true
        model: graph.links
        spacing: Skin.space.lg
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: ScrollBar {}
        delegate: ColumnLayout {
            id: relation
            required property var modelData
            width: list.width - Skin.space.sm
            spacing: Skin.space.sm
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                font.pixelSize: Skin.text.caption
                text: relation.modelData.name
                color: Skin.colors.muted
            }
            GridLayout {
                Layout.fillWidth: true
                columns: graph.compact ? 1 : 3
                columnSpacing: 0
                rowSpacing: 0
                Node {
                    title: relation.modelData.from
                    fields: relation.modelData.left
                }
                Item {
                    Layout.alignment: Qt.AlignCenter
                    implicitWidth: Skin.sizes.row
                    implicitHeight: Skin.sizes.button
                    Rectangle {
                        anchors.centerIn: parent
                        width: graph.compact ? Skin.sizes.border : parent.width
                        height: graph.compact ? parent.height : Skin.sizes.border
                        color: Skin.colors.accent
                    }
                    Rectangle {
                        anchors.centerIn: parent
                        color: Skin.colors.base
                        width: Skin.sizes.iconTitle
                        height: width
                        Caption {
                            anchors.centerIn: parent
                            color: Skin.colors.accent
                            font.pixelSize: Skin.text.label
                            text: graph.compact ? "↓" : "→"
                        }
                    }
                }
                Node {
                    title: relation.modelData.to
                    fields: relation.modelData.right
                }
            }
        }
    }
    DbText {
        visible: !!graph.db.result?.truncated
        text: graph.labels.dbTruncated
    }
}
