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
    readonly property var folder: chat.workdir
    readonly property string taskId: chat.taskId == null || chat.taskId === ""
        ? "" : String(chat.taskId)
    readonly property bool hasTask: !!taskId
    readonly property string projectId: folder?.kind === "project" ? folder.projectId || "" : ""
    readonly property string effectiveRepo: projectId
        ? (folder?.repoKey || desk.catalog.primaryRepo(projectId)) : ""
    readonly property string knownBranch: projectId && effectiveRepo
        ? desk.knownBranch(projectId, effectiveRepo, folder?.worktreePath || "") : ""
    readonly property bool hasFolder: !!projectId && !!effectiveRepo
        && (!!folder?.repoKey || !!folder?.worktreePath
            || (desk.catalog.project(projectId)?.repos?.length || 0) > 0)
    readonly property string projectTitle: projectId
        ? (desk.catalog.project(projectId)?.title || projectId)
        : folder?.kind === "path" ? labels.workspacePath : labels.noProject
    readonly property string folderLabel: hasFolder
        ? workspaceModel.folderLabel(folder, desk.catalog, knownBranch, labels) : ""
    readonly property string folderText: hasTask
        ? labels.workspaceAfterUnlinkShort.replace("{folder}", folderLabel) : folderLabel
    readonly property string branchTitle: knownBranch
        || (folder?.worktreePath ? workspaceModel.baseName(folder.worktreePath) : "")
    readonly property string taskText: hasTask ? "#" + taskId : labels.workspaceAddTask
    readonly property string projectDescription: hasTask
        ? labels.workspaceAfterUnlinkShort.replace("{folder}", projectTitle)
        : labels.workspace + " · " + projectTitle
    readonly property string folderDescription: hasTask
        ? labels.workspaceAfterUnlinkShort.replace("{folder}", folderLabel)
        : labels.treeChatPicker + " · " + (folder?.worktreePath || folderLabel)
    readonly property string locationText: hasTask ? "#" + taskId
        : projectId && hasFolder ? folderLabel
        : projectId ? projectTitle
        : folder?.kind === "path" ? folder.path : labels.noProject
    readonly property string locationName: hasTask
        ? labels.task + " #" + taskId
        : projectId ? labels.workspace + " · " + locationText
        : folder?.kind === "path" ? labels.workspacePath + " · " + folder.path
        : labels.workspace + " · " + labels.noProject
    signal find()

    WorkspaceModel {
        id: workspaceModel
    }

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
        } else if (action === "compact") {
            desk.contextDialog.request("compact")
        } else if (action === "workspace") {
            desk.openWorkspace(actionsButton, "smart")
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
            Layout.maximumWidth: header.small ? header.width
                : Math.max(90, header.width * (header.hasFolder ? 0.28 : 0.42))
            spacing: Skin.space.hairline
            AbstractButton {
                id: title
                objectName: "rename"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                clip: true
                Accessible.name: header.labels.rename
                ToolTip.visible: hovered
                ToolTip.text: header.labels.rename
                ToolTip.delay: Skin.motion.hint
                enabled: header.desk.connected && header.desk.ready && !header.desk.session.busy
                onClicked: header.desk.options("rename")
                contentItem: Caption {
                    text: header.desk.catalog.chatLabel(header.chat, header.labels.newChat)
                    color: title.hovered || title.visualFocus ? Skin.colors.accent : Skin.colors.ink
                    font.pixelSize: header.small ? Skin.text.compactTitle : Skin.text.title
                    font.weight: Skin.text.strong
                }
            }
            AbstractButton {
                id: location
                objectName: "chat-root-compact"
                readonly property string currentBranch: header.hasTask ? "" : header.branchTitle
                visible: header.small
                Layout.fillWidth: true
                Layout.preferredHeight: 20
                enabled: header.editable
                Accessible.name: header.locationName
                onClicked: header.desk.openWorkspace(location, "smart")
                contentItem: RowLayout {
                    spacing: Skin.space.tool
                    Glyph {
                        name: header.hasTask ? "task"
                            : header.branchTitle ? "branch" : "folder"
                        size: Skin.sizes.iconDetail
                        ink: Skin.colors.muted
                    }
                    Caption {
                        Layout.minimumWidth: 0
                        color: location.hovered || location.visualFocus
                            ? Skin.colors.accent
                            : header.hasTask ? Skin.colors.accent
                            : header.branchTitle ? Skin.colors.ok : Skin.colors.muted
                        text: header.locationText
                        font.pixelSize: Skin.text.meta
                        elide: Text.ElideMiddle
                    }
                    Glyph {
                        visible: !header.hasTask && (header.hasFolder || !!header.branchTitle)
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
            id: projectButton
            objectName: "chat-project"
            visible: !header.small
            Layout.maximumWidth: Math.min(210, header.width * 0.21)
            Layout.minimumWidth: Skin.sizes.button
            clip: true
            text: header.projectTitle
            symbol: "folder"
            description: header.projectDescription
            flatStyle: true
            dropdown: true
            enabled: header.editable
            ink: header.hasTask ? Skin.colors.muted : Skin.colors.soft
            onClicked: header.desk.openWorkspace(projectButton, "project")
        }
        DeskButton {
            id: folderButton
            objectName: "chat-worktree"
            visible: !header.small && header.hasFolder
            Layout.maximumWidth: Math.min(Skin.sizes.choiceWidth, header.width * 0.22)
            Layout.minimumWidth: Skin.sizes.button
            clip: true
            symbol: header.branchTitle ? "branch" : "folder"
            text: header.folderText
            flatStyle: true
            ink: header.hasTask ? Skin.colors.muted : header.branchTitle ? Skin.colors.ok
                : Skin.colors.soft
            dropdown: true
            description: header.folderDescription
            enabled: header.editable
            onClicked: header.desk.openWorkspace(folderButton, "folder")
        }
        Item {
            visible: !header.small
            Layout.fillWidth: true
        }
        DeskButton {
            id: taskButton
            objectName: "chat-task"
            visible: !header.small
            Layout.maximumWidth: 132
            Layout.minimumWidth: Skin.sizes.button
            text: header.taskText
            description: header.hasTask ? header.labels.task + " #" + header.taskId
                : header.labels.task
            symbol: "task"
            font.pixelSize: Skin.text.caption
            flatStyle: true
            enabled: header.editable
            selected: header.hasTask
            onClicked: header.desk.openWorkspace(taskButton, "task")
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
            id: actionsButton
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
                            model: ["rename", "options", "workspace", "compact", "pin", "unread",
                                "archive", "reload", "settings"]
                            DeskButton {
                                required property string modelData
                                required property int index
                                objectName: "menu-" + modelData
                                Layout.fillWidth: true
                                flatStyle: true
                                alignLeft: true
                                enabled: ["workspace","options"].includes(modelData) ? header.editable
                                    : modelData === "compact" ? header.desk.contextDialog.canChange
                                    : modelData === "settings" ? true
                                    : modelData === "reload" ? !header.pages.loading
                                    : header.desk.connected && header.desk.ready && !header.desk.session.busy
                                        && !(modelData === "archive" && header.desk.session.running)
                                symbol: ["edit","options","folder","context","pin","unread","archive",
                                    "refresh","settings"][index]
                                text: header.labels[["rename","options","workspace","compact",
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
