pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../components"
import "../theme"

Rectangle {
    id: bar
    required property Navigation nav
    required property SectionMenu menu
    implicitHeight: 60
    color: Skin.rail
    Rectangle {
        width: parent.width
        height: 1
        color: Skin.line
    }
    RowLayout {
        anchors.fill: parent
        anchors.margins: 3
        spacing: 3
        Repeater {
            model: ["sections", "chats", "dock"]
            delegate: AbstractButton {
                id: button
                required property string modelData
                objectName: "phone-" + modelData
                readonly property bool active: modelData === "dock"
                    ? !!bar.nav.tool : modelData === "chats" ? bar.nav.inChat
                    : !bar.nav.inChat && !bar.nav.tool
                readonly property string title: modelData === "dock" ? bar.nav.labels.tools
                    : bar.nav.labels[modelData]
                Layout.fillWidth: true
                Layout.preferredWidth: 1
                Layout.fillHeight: true
                Accessible.name: title
                Accessible.checked: active
                onClicked: {
                    if (modelData === "chats") {
                        if (bar.nav.inChat && bar.nav.desk.chatId) {
                            bar.nav.desk.swiped = !bar.nav.desk.swiped
                            InputMethod.hide()
                        }
                        bar.nav.home()
                    } else {
                        bar.menu.show(modelData, button)
                    }
                }
                background: Rectangle {
                    radius: 9
                    color: button.down ? Skin.hover : "transparent"
                    border.width: button.visualFocus ? 1 : 0
                    border.color: Skin.accent
                }
                contentItem: ColumnLayout {
                    spacing: 1
                    Glyph {
                        Layout.alignment: Qt.AlignHCenter
                        name: button.modelData === "dock" ? "tools" : button.modelData === "chats"
                            ? "chat" : "menu"
                        ink: button.active ? Skin.accent : Skin.soft
                    }
                    Caption {
                        Layout.alignment: Qt.AlignHCenter
                        text: button.title
                        font.pixelSize: 11
                        font.weight: Font.Medium
                        color: button.active ? Skin.accent : Skin.soft
                    }
                }
            }
        }
    }
}
