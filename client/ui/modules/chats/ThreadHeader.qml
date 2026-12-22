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
    readonly property bool small: width < Skin.limits.header
    readonly property bool editable: desk.session.editable
    readonly property string project: desk.projectTitle(chat.workdir?.projectId)
        + (chat.workdir?.repoKey ? " / " + chat.workdir.repoKey : "")
    readonly property var folder: chat.workdir
    readonly property string repo: folder?.repoKey || desk.catalog.primaryRepo(folder?.projectId)
    readonly property string branch: folder?.kind === "project" && repo && !chat.taskId
        ? desk.trees.titleFor(folder.projectId, repo, folder.worktreePath || "") : ""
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
        spacing: header.small ? Skin.space.hairline : Skin.space.tool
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
            Layout.minimumWidth: 0
            Layout.maximumWidth: header.small ? header.width : header.width * (header.branch ? 0.34 : 0.48)
            spacing: Skin.space.hairline
            AbstractButton {
                id: title
                objectName: "rename"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Accessible.name: header.labels.rename
                ToolTip.visible: hovered
                ToolTip.text: header.labels.rename
                ToolTip.delay: Skin.motion.hint
                enabled: header.desk.connected && header.desk.ready && !header.desk.session.busy
                onClicked: header.desk.options("rename")
                contentItem: Caption {
                    text: header.chat.title || header.labels.unnamed
                    color: title.hovered || title.visualFocus ? Skin.colors.accent : Skin.colors.ink
                    font.pixelSize: header.small ? Skin.text.compactTitle : Skin.text.title
                    font.weight: Skin.text.strong
                }
            }
            AbstractButton {
                id: location
                objectName: "chat-root-compact"
                readonly property string currentBranch: header.branch
                visible: header.small
                Layout.fillWidth: true
                Layout.preferredHeight: 20
                enabled: header.editable
                Accessible.name: header.branch ? header.labels.treeChatPicker + " · " + header.branch
                    : header.labels.workspace + " · " + header.project
                onClicked: header.branch ? header.desk.trees.show(location) : header.desk.options("workspace")
                contentItem: RowLayout {
                    spacing: Skin.space.tool
                    Glyph {
                        name: header.branch ? "branch" : "folder"
                        size: Skin.sizes.iconDetail
                        ink: Skin.colors.muted
                    }
                    Caption {
                        Layout.minimumWidth: 0
                        color: location.hovered || location.visualFocus
                            ? Skin.colors.accent : header.branch ? Skin.colors.ok : Skin.colors.muted
                        text: header.branch || header.project
                            + (header.chat.taskId ? "  ·  #" + header.chat.taskId : "")
                        font.pixelSize: Skin.text.meta
                        elide: Text.ElideMiddle
                    }
                    Glyph {
                        visible: !!header.branch
                        name: "arrow"
                        ink: Skin.colors.muted
                        size: Skin.sizes.iconArrow
                    }
                    Item { Layout.fillWidth: true }
                }
            }
        }
        Separator {
            vertical: true
            visible: !header.small
            Layout.leftMargin: Skin.space.lg
            Layout.rightMargin: Skin.space.tool
        }
        DeskButton {
            visible: !header.small
            Layout.maximumWidth: Math.min(290, header.width * (header.branch ? 0.24 : 0.33))
            Layout.minimumWidth: Skin.sizes.button
            text: header.project
            symbol: "folder"
            description: header.labels.workspace + " · " + text
            enabled: header.editable
            flatStyle: true
            dropdown: true
            onClicked: header.desk.options("workspace")
        }
        DeskButton {
            id: tree
            objectName: "chat-worktree"
            visible: !header.small && !!header.branch
            Layout.maximumWidth: Math.min(Skin.sizes.choiceWidth, header.width * 0.25)
            Layout.minimumWidth: Skin.sizes.button
            symbol: "branch"
            text: header.branch
            flatStyle: true
            ink: Skin.colors.ok
            dropdown: true
            description: header.labels.treeChatPicker + " · "
                + (header.folder?.worktreePath || header.project)
            selected: header.desk.trees.visible
            enabled: header.editable
            onClicked: header.desk.trees.show(tree)
        }
        Item {
            visible: !header.small
            Layout.fillWidth: true
        }
        DeskButton {
            visible: !header.small && (!header.branch || header.width >= Skin.limits.split)
            Layout.maximumWidth: 145
            text: header.chat.taskId ? "#" + header.chat.taskId : header.labels.noTask
            description: header.labels.task
            symbol: "task"
            font.pixelSize: Skin.text.caption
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
                padding: Skin.space.sm
                x: parent.width - width
                y: parent.height + 5
                margins: Skin.space.sm
                modal: true
                focus: true
                Overlay.modal: Rectangle { color: Skin.colors.menuShade }
                background: PopupSurface {}
                contentItem: Flickable {
                    contentWidth: width
                    contentHeight: items.implicitHeight
                    clip: true
                    boundsBehavior: Flickable.StopAtBounds
                    ScrollBar.vertical: ScrollBar {}
                    ColumnLayout {
                        id: items
                        width: parent.width
                        spacing: Skin.space.micro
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
                                    : header.desk.connected && header.desk.ready && !header.desk.session.busy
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
