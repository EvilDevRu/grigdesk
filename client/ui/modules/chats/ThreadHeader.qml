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
    readonly property bool compactEdit: small && title.editing
    readonly property bool drafting: desk.start.composing
    readonly property bool editable: !drafting && desk.session.editable
    readonly property bool cardReady: !drafting && desk.connected && desk.ready
    readonly property var folder: chat.workdir
    readonly property string taskId: chat.taskId == null || chat.taskId === ""
        ? "" : String(chat.taskId)
    readonly property bool hasTask: !!taskId
    readonly property var boardTask: chat.boardTask || null
    readonly property string driver: boardTask?.source?.split("@")[0] || ""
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
    readonly property string taskText: boardTask ? "#" + boardTask.id
        : hasTask ? "#" + taskId : labels.workspaceAddTask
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

    Connections {
        target: header.desk.session

        function onChatIdChanged() {
            title.finish()
        }

        function onCommitted(kind) {
            if (kind === "rename") {
                title.finish()
            }
        }
    }

    /**
     * Сначала закрываем меню, чтобы оно вернуло фокус в шапку.
     * Затем передаём его полю переименования или выбранной панели.
     */
    function execute(action) {
        menu.close()

        if (action === "rename") {
            title.edit()
        } else if (action === "options") {
            desk.openModelPicker()
        } else if (action === "reload") {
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
        }
    }

    RowLayout {
        anchors.fill: parent
        spacing: header.small ? Skin.space.hairline : Skin.space.tool
        DeskButton {
            objectName: header.drafting ? "backDraft" : "back"
            visible: header.desk.compact || (header.drafting && !header.desk.start.options)
            symbol: "back"
            flatStyle: true
            description: header.labels.back
            onClicked: header.desk.backToList()
        }
        ColumnLayout {
            Layout.fillWidth: header.small
            Layout.minimumWidth: title.editing && !header.small ? Skin.sizes.formField : 0
            Layout.maximumWidth: header.small || title.editing ? header.width
                : Math.max(90, header.width * (header.hasFolder ? 0.28 : 0.42))
            spacing: Skin.space.hairline
            EditableCaption {
                id: title
                actionName: "rename"
                fieldName: "chatTitle"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                labels: header.labels
                text: header.desk.catalog.chatLabel(header.chat, header.labels.newChat)
                value: header.chat.title || ""
                placeholderText: header.labels.title
                pixelSize: header.small ? Skin.text.compactTitle : Skin.text.title
                enabled: header.cardReady
                saving: header.desk.session.busy
                onSubmitted: next => header.desk.session.perform("rename", {title: next})
            }
            AbstractButton {
                id: location
                objectName: "chat-root-compact"
                readonly property string currentBranch: header.hasTask ? "" : header.branchTitle
                visible: header.small && !title.editing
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
            visible: !header.small || !!header.boardTask && !header.compactEdit
            Layout.maximumWidth: 132
            Layout.minimumWidth: Skin.sizes.button
            text: header.taskText
            description: header.boardTask ? header.driver + " · " + header.taskText
                : header.hasTask ? header.labels.task + " #" + header.taskId
                : header.labels.task
            symbol: "task"
            font.pixelSize: Skin.text.caption
            flatStyle: true
            enabled: header.boardTask ? header.cardReady : header.editable
            selected: header.hasTask || !!header.boardTask
            onClicked: {
                if (header.boardTask) {
                    const address = Object.assign({driver: header.driver}, header.boardTask)
                    header.desk.events.openBoardTask(address)
                } else {
                    header.desk.openWorkspace(taskButton, "task")
                }
            }
        }
        DeskButton {
            objectName: "find"
            visible: !header.compactEdit
            enabled: !header.drafting
            description: header.labels.find
            symbol: "search"
            flatStyle: true
            selected: header.searching
            onClicked: header.find()
        }
        DeskButton {
            id: actionsButton
            objectName: "actions"
            visible: !header.compactEdit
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
                                enabled: modelData === "options" ? header.desk.controls.canEdit
                                    : modelData === "workspace" ? header.editable
                                    : modelData === "compact" ? header.desk.contextDialog.canChange
                                    : modelData === "settings" ? true
                                    : modelData === "reload" ? !header.drafting && !header.pages.loading
                                    : header.cardReady && !header.desk.session.busy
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
