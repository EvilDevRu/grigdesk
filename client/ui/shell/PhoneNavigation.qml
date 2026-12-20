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
    implicitHeight: Skin.sizes.phoneBar
    color: Skin.colors.rail
    Separator {
        width: parent.width
    }
    RowLayout {
        anchors.fill: parent
        anchors.margins: Skin.space.tiny
        spacing: Skin.space.tiny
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
                background: ActionSurface { control: button }
                contentItem: ColumnLayout {
                    spacing: Skin.space.hairline
                    Glyph {
                        Layout.alignment: Qt.AlignHCenter
                        name: button.modelData === "dock" ? "tools" : button.modelData === "chats"
                            ? "chat" : "menu"
                        ink: button.active ? Skin.colors.accent : Skin.colors.soft
                    }
                    Caption {
                        Layout.alignment: Qt.AlignHCenter
                        text: button.title
                        font.pixelSize: Skin.text.meta
                        font.weight: Skin.text.medium
                        color: button.active ? Skin.colors.accent : Skin.colors.soft
                    }
                }
            }
        }
    }
}
