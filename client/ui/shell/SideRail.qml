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
    readonly property int buttonSize: Skin.button
    implicitWidth: buttonSize + 12
    color: Skin.rail
    Accessible.role: Accessible.ToolBar
    Accessible.name: label

    Rectangle {
        height: parent.height
        color: Skin.line
        width: 1
        x: rail.rightSide ? 0 : parent.width - width
    }
    Flickable {
        id: scroll
        anchors.fill: parent
        clip: true
        contentHeight: buttons.implicitHeight + 14
        boundsBehavior: Flickable.StopAtBounds
        flickableDirection: Flickable.VerticalFlick
        Column {
            id: buttons
            y: 7
            width: parent.width
            spacing: 4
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
                        Rectangle {
                            anchors.centerIn: parent
                            width: 21
                            height: 1
                            color: Skin.line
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
                        ink: selected || hovered ? Skin.accent : Skin.muted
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
                        Rectangle {
                            visible: !!row.modelData.count
                            anchors.right: parent.right
                            anchors.top: parent.top
                            anchors.margins: 5
                            width: 7
                            height: 7
                            radius: 4
                            color: row.modelData.id === "pipeline" ? Skin.accents[3] : Skin.accent
                            border.color: Skin.rail
                        }
                    }
                }
            }
        }
    }
}
