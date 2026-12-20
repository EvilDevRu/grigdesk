pragma ComponentBehavior: Bound
import QtQuick
import "../components"
import "../theme"

Rectangle {
    id: rail
    required property var entries
    required property string selected
    required property bool rightSide
    required property string label
    signal pick(var entry, Item trigger)
    readonly property int buttonSize: Skin.sizes.button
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
        clip: true
        contentHeight: buttons.implicitHeight + buttons.y * 2
        boundsBehavior: Flickable.StopAtBounds
        flickableDirection: Flickable.VerticalFlick
        Column {
            id: buttons
            y: Skin.space.compact
            width: parent.width
            spacing: Skin.space.xs
            Repeater {
                model: rail.entries
                delegate: Column {
                    id: row
                    required property int index
                    required property var modelData
                    readonly property bool divide: index > 0
                        && rail.entries[index - 1]?.group !== modelData.group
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
                    DeskButton {
                        id: button
                        objectName: "rail-" + row.modelData.id
                        anchors.horizontalCenter: parent.horizontalCenter
                        implicitHeight: rail.buttonSize
                        implicitWidth: rail.buttonSize
                        selected: rail.selected === row.modelData.id
                        symbol: row.modelData.symbol
                        description: row.modelData.title
                            + (row.modelData.shortcut ? "   " + row.modelData.shortcut : "")
                            + (row.modelData.count ? " · " + row.modelData.count : "")
                        flatStyle: true
                        ink: selected || hovered ? Skin.colors.accent : Skin.colors.muted
                        bottomPadding: 0
                        topPadding: 0
                        Accessible.checked: selected
                        onClicked: rail.pick(row.modelData, button)
                        onActiveFocusChanged: {
                            if (activeFocus) {
                                const pos = mapToItem(buttons, 0, 0).y
                                scroll.contentY = Math.max(0, Math.min(pos, Math.max(scroll.contentY,
                                    pos + height + 12 - scroll.height)))
                            }
                        }
                        Dot {
                            visible: !!row.modelData.count
                            anchors.right: parent.right
                            anchors.top: parent.top
                            anchors.margins: Skin.space.tool
                            color: row.modelData.id === "pipeline" ? Skin.colors.pending
                                : row.modelData.id === "ssh" ? Skin.colors.ok : Skin.colors.accent
                            border.color: Skin.colors.rail
                        }
                    }
                }
            }
        }
    }
}
