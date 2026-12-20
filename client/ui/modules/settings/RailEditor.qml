pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"
import "../../shell"

ColumnLayout {
    id: editor
    required property Navigation nav
    required property var draft
    readonly property var labels: nav.labels
    property string side: "left"
    readonly property var entries: nav.arrange(side, draft, true)
    readonly property var hidden: draft[side + "Hidden"]
    signal change(string key, var value)
    spacing: Skin.space.xs

    /**
     * Меняем порядок идентификаторов только для выбранного меню.
     * Отключённые на машине плагины сохраняют место в конце списка.
     */
    function move(index, delta) {
        const ids = entries.map(e => e.id)
        const key = side + "Order"
        const missing = draft[key].filter(id => !ids.includes(id))
        const item = ids.splice(index, 1)
        ids.splice(index + delta, 0, item[0])
        change(key, ids.concat(missing))
    }

    RowLayout {
        Layout.fillWidth: true
        Repeater {
            model: ["left", "right"]
            DeskButton {
                required property string modelData
                objectName: "customize-" + modelData
                Layout.fillWidth: true
                Layout.preferredWidth: 1
                flatStyle: true
                tabStyle: true
                text: editor.labels[modelData + "Side"]
                selected: editor.side === modelData
                onClicked: editor.side = modelData
            }
        }
        DeskButton {
            objectName: "resetSide"
            symbol: "refresh"
            flatStyle: true
            description: editor.labels.resetSide
            onClicked: {
                editor.change(editor.side + "Order", [])
                editor.change(editor.side + "Hidden", [])
            }
        }
    }
    Repeater {
        model: editor.entries
        RowLayout {
            id: row
            required property int index
            required property var modelData
            readonly property bool shown: !editor.hidden.includes(modelData.id)
            Layout.fillWidth: true
            spacing: Skin.space.xs
            Glyph {
                name: row.modelData.symbol
                ink: row.shown ? Skin.colors.accent : Skin.colors.muted
            }
            Caption {
                Layout.fillWidth: true
                Layout.leftMargin: Skin.space.tool
                color: row.shown ? Skin.colors.ink : Skin.colors.muted
                text: row.modelData.title
            }
            DeskButton {
                objectName: "up-" + row.modelData.id
                symbol: "up"
                flatStyle: true
                enabled: row.index > 0
                description: editor.labels.moveUp
                onClicked: editor.move(row.index, -1)
            }
            DeskButton {
                objectName: "down-" + row.modelData.id
                symbol: "down"
                flatStyle: true
                enabled: row.index + 1 < editor.entries.length
                description: editor.labels.moveDown
                onClicked: editor.move(row.index, 1)
            }
            DeskButton {
                objectName: "toggle-" + row.modelData.id
                symbol: row.shown ? "check" : "plus"
                selected: row.shown
                enabled: row.modelData.id !== "chats"
                description: (row.shown ? editor.labels.hideItem : editor.labels.showItem)
                    + " · " + row.modelData.title
                Accessible.checked: row.shown
                onClicked: editor.change(editor.side + "Hidden", row.shown
                    ? editor.hidden.concat([row.modelData.id])
                    : editor.hidden.filter(id => id !== row.modelData.id))
            }
        }
    }
}
