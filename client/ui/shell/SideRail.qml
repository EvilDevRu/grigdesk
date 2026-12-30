pragma ComponentBehavior: Bound
import QtQuick
import "../components"
import "../theme"

Rectangle {
    id: rail
    required property Navigation nav
    required property string selected
    required property bool rightSide
    required property string label
    signal pick(var entry, Item trigger)
    readonly property var entries: rightSide ? nav.right : nav.left
    readonly property int buttonSize: Skin.sizes.button
    readonly property var pinned: entries.find(entry => entry.pinned)
    readonly property var scrolling: pinned ? entries.filter(entry => !entry.pinned) : entries
    readonly property int inset: Math.round((Skin.sizes.headingRow - buttonSize) / 2)
    implicitWidth: buttonSize + Skin.space.lg
    color: Skin.colors.rail
    Accessible.role: Accessible.ToolBar
    Accessible.name: label

    Separator {
        vertical: true
        height: parent.height
        x: rail.rightSide ? 0 : parent.width - width
    }
    Flickable {
        id: scroll
        anchors.fill: parent
        anchors.bottomMargin: rail.pinned ? Skin.sizes.headingRow : 0
        clip: true
        contentHeight: buttons.implicitHeight + buttons.y * 2
        boundsBehavior: Flickable.StopAtBounds
        flickableDirection: Flickable.VerticalFlick
        Column {
            id: buttons
            y: rail.inset
            width: parent.width
            spacing: Skin.space.xs
            Repeater {
                model: rail.scrolling
                delegate: Column {
                    id: row
                    required property int index
                    required property var modelData
                    readonly property bool divide: index > 0
                        && rail.scrolling[index - 1]?.group !== modelData.group
                    width: rail.width
                    Item {
                        visible: row.divide
                        width: parent.width
                        height: 15
                        Separator {
                            anchors.centerIn: parent
                            width: 21
                        }
                    }
                    RailButton {
                        entry: row.modelData
                        anchors.horizontalCenter: row.horizontalCenter
                        onActiveFocusChanged: {
                            if (activeFocus) {
                                const pos = mapToItem(buttons, 0, 0).y
                                scroll.contentY = Math.max(0, Math.min(pos, Math.max(scroll.contentY,
                                    pos + height + 12 - scroll.height)))
                            }
                        }
                    }
                }
            }
        }
    }
    Repeater {
        model: rail.pinned ? [rail.pinned] : []
        RailButton {
            required property var modelData
            entry: modelData
            anchors.horizontalCenter: rail.horizontalCenter
            anchors.bottom: rail.bottom
            anchors.bottomMargin: rail.inset
        }
    }

    component RailButton: DeskButton {
        id: button
        required property var entry
        readonly property int count: rail.nav.count(entry.id)
        objectName: "rail-" + button.entry.id
        implicitHeight: rail.buttonSize
        implicitWidth: rail.buttonSize
        selected: rail.selected === button.entry.id
        symbol: button.entry.symbol
        description: button.entry.title
            + (button.entry.shortcut ? "   " + button.entry.shortcut : "")
            + (button.count ? " · " + button.count : "")
        flatStyle: true
        ink: selected || hovered ? Skin.colors.accent : Skin.colors.muted
        bottomPadding: 0
        topPadding: 0
        Accessible.checked: selected
        onClicked: rail.pick(button.entry, button)
        Dot {
            visible: !!button.count
            anchors.right: parent.right
            anchors.top: parent.top
            anchors.margins: Skin.space.tool
            color: button.entry.id === "pipeline" ? Skin.colors.pending
                : button.entry.id === "ssh" ? Skin.colors.ok : Skin.colors.accent
            border.color: Skin.colors.rail
        }
    }
}
