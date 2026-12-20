pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Item {
    id: header
    required property var desk
    required property var pages
    required property var labels
    required property var chat
    required property bool searching
    readonly property bool small: width < 565
    readonly property bool editable: desk.session.editable
    readonly property string project: desk.projectTitle(chat.workdir?.projectId)
        + (chat.workdir?.repoKey ? " / " + chat.workdir.repoKey : "")
    signal find()

    /**
     * Имена действий общие для меню и формы, флаги переписки
     * меняются только через явное действие с текущей версией чата.
     */
    function execute(action) {
        menu.close()
        if (action === "reload") {
            pages.fetch(false)
        } else if (action === "settings") {
            desk.events.settings("appearance")
        } else if (["pin", "unread", "archive"].includes(action)) {
            const field = { pin: "pinned", unread: "unread", archive: "archived" }[action]
            desk.session.perform(action, {value: !chat[field]})
        } else {
            desk.options(action)
        }
    }

    RowLayout {
        anchors.fill: parent
        spacing: header.small ? 1 : 5
        DeskButton {
            objectName: "back"
            visible: header.desk.compact
            symbol: "back"
            flatStyle: true
            description: header.labels.back
            onClicked: header.desk.backToList()
        }
        ColumnLayout {
            Layout.fillWidth: header.small
            Layout.maximumWidth: header.small ? header.width : header.width * 0.48
            spacing: 1
            AbstractButton {
                id: title
                objectName: "rename"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Accessible.name: header.labels.rename
                ToolTip.visible: hovered
                ToolTip.text: header.labels.rename
                ToolTip.delay: 450
                enabled: header.desk.ready && !header.desk.session.busy
                onClicked: header.desk.options("rename")
                contentItem: Caption {
                    text: header.chat.title || header.labels.unnamed
                    color: title.hovered || title.visualFocus ? Skin.accent : Skin.ink
                    font.pixelSize: header.small ? 16 : 17
                    font.weight: Font.DemiBold
                }
            }
            AbstractButton {
                id: location
                visible: header.small
                Layout.fillWidth: true
                Layout.preferredHeight: 20
                enabled: header.editable
                Accessible.name: header.labels.workspace + " · " + header.project
                onClicked: header.desk.options("workspace")
                contentItem: RowLayout {
                    spacing: 5
                    Glyph {
                        name: "folder"
                        size: 13
                        ink: Skin.muted
                    }
                    Caption {
                        Layout.fillWidth: true
                        color: location.hovered || location.visualFocus ? Skin.accent : Skin.muted
                        text: header.project + (header.chat.taskId ? "  ·  #" + header.chat.taskId : "")
                        font.pixelSize: 11
                    }
                }
            }
        }
        Rectangle {
            visible: !header.small
            Layout.leftMargin: 12
            Layout.rightMargin: 5
            implicitWidth: 1
            implicitHeight: 16
            color: Skin.line
        }
        DeskButton {
            visible: !header.small
            Layout.maximumWidth: Math.min(290, header.width * 0.33)
            text: header.project
            symbol: "folder"
            description: header.labels.workspace + " · " + text
            enabled: header.editable
            flatStyle: true
            dropdown: true
            onClicked: header.desk.options("workspace")
        }
        Item {
            visible: !header.small
            Layout.fillWidth: true
        }
        DeskButton {
            visible: !header.small
            Layout.maximumWidth: 145
            text: header.chat.taskId ? "#" + header.chat.taskId : header.labels.noTask
            description: header.labels.task
            symbol: "task"
            font.pixelSize: 12
            flatStyle: true
            enabled: header.editable
            onClicked: header.desk.options("workspace")
        }
        DeskButton {
            objectName: "find"
            description: header.labels.find
            symbol: "search"
            flatStyle: true
            selected: header.searching
            onClicked: header.find()
        }
        DeskButton {
            objectName: "actions"
            description: header.labels.actions
            symbol: "more"
            flatStyle: true
            onClicked: menu.open()

            Popup {
                id: menu
                width: 256
                height: Math.min(items.implicitHeight + 12, header.desk.height / Skin.zoom - 24)
                padding: 6
                x: parent.width - width
                y: parent.height + 5
                margins: 6
                modal: true
                focus: true
                Overlay.modal: Rectangle { color: "#44050912" }
                background: Rectangle {
                    color: Skin.side
                    border.color: Skin.line
                    radius: 12
                }
                contentItem: Flickable {
                    contentWidth: width
                    contentHeight: items.implicitHeight
                    clip: true
                    boundsBehavior: Flickable.StopAtBounds
                    ScrollBar.vertical: ScrollBar {}
                    ColumnLayout {
                        id: items
                        width: parent.width
                        spacing: 2
                        Repeater {
                            model: ["rename", "options", "workspace", "context", "pin", "unread",
                                "archive", "reload", "settings"]
                            DeskButton {
                                required property string modelData
                                required property int index
                                objectName: "menu-" + modelData
                                Layout.fillWidth: true
                                flatStyle: true
                                alignLeft: true
                                enabled: ["workspace","options"].includes(modelData) ? header.editable
                                    : modelData === "settings" ? true
                                    : modelData === "reload" ? !header.pages.loading
                                    : header.desk.ready && !header.desk.session.busy
                                        && !(modelData === "archive" && header.desk.session.running)
                                symbol: ["edit","options","folder","context","pin","unread","archive",
                                    "refresh","settings"][index]
                                text: header.labels[["rename","options","workspace","context",
                                    header.chat.pinned ? "unpin" : "pin",
                                    header.chat.unread ? "markRead" : "markUnread",
                                    header.chat.archived ? "restore" : "toArchive",
                                    "reload","settings"][index]]
                                onClicked: header.execute(modelData)
                            }
                        }
                    }
                }
            }
        }
    }
}
