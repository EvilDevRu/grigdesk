pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Popup {
    id: menu
    required property var shelf
    readonly property var session: shelf.session
    readonly property var labels: shelf.labels
    readonly property var info: session.treeDetails.find(row => row.path === tree.path)
    readonly property bool available: info?.blocked !== "treeUnavailable"
    readonly property string reason: tree.main ? labels.treeMainProtected
        : tree.registered ? labels.treeRegistered
        : tree.path === session.root ? labels.treeSwitchFirst
        : shelf.isLinked(tree) ? labels.treeLinked
        : labels[info?.blocked] || labels[shelf.failure] || (info?.version ? "" : labels.treeChangesUnknown)
    property var tree: ({})
    readonly property Item overlay: shelf.Overlay.overlay
    parent: overlay
    width: Math.min(Skin.limits.minimum, overlay.width / scale - 2 * padding)
    height: Math.min(choices.implicitHeight + 2 * padding, overlay.height / scale - 2 * padding)
    padding: Skin.space.md
    modal: true
    focus: true
    scale: Skin.zoom
    transformOrigin: Popup.TopLeft
    background: PopupSurface {}
    Overlay.modal: Rectangle { color: Skin.colors.menuShade }

    /**
     * Делегат может исчезнуть при обновлении списка. Меню живёт в слое окна
     * и удерживает конкретный путь даже при изменении порядка строк.
     */
    function show(owner, row) {
        tree = row
        const point = owner.mapToItem(overlay, owner.width, 0)
        x = Math.max(padding, Math.min(point.x, overlay.width - (width + padding) * scale))
        y = Math.max(padding, Math.min(point.y - padding, overlay.height - (height + padding) * scale))
        shelf.inspect()
        open()
    }

    /**
     * Подтверждение фиксирует путь и версию именно той папки, которую видели.
     * Сервер независимо проверяет занятость, состояние Git и идентичность копии.
     */
    function confirmRemoval() {
        const project = session.project
        const repo = session.repo
        const row = tree
        const version = info.version
        const details = row.path + "\n" + labels.treeKeepBranch.replace("{branch}", info.branch)
        close()
        session.prompt(labels.treeConfirm, details, labels.treeDelete, () => {
            if (session.writing || session.project !== project || session.repo !== repo
                    || row.path === session.root || shelf.isLinked(row)) {
                session.fail("treeStale")
                return
            }

            session.operation = "treeWorking"
            session.request(session.action, "worktree-remove", {
                root: row.path,
                version,
                confirmed: true
            }, () => shelf.events.treesChanged(project, repo), reason => {
                shelf.events.treesChanged(project, repo)
                session.fail(reason === "offline" ? "treeUnavailableReply" : reason)
            })
        })
    }

    component Entry: DeskButton {
        Layout.fillWidth: true
        Layout.preferredHeight: Skin.sizes.toolsMenuRow
        flatStyle: true
        alignLeft: true
        ink: Skin.colors.soft
        font.pixelSize: Skin.text.label
        enabled: menu.available && !menu.session.writing
    }

    contentItem: Flickable {
        contentWidth: width
        contentHeight: choices.implicitHeight
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: ScrollBar {}
        ColumnLayout {
            id: choices
            width: parent.width
            spacing: Skin.space.micro
            Caption {
                Layout.leftMargin: Skin.space.md
                Layout.topMargin: Skin.space.sm
                Layout.fillWidth: true
                text: menu.info?.branch || menu.tree.branch || menu.tree.name || ""
                font.pixelSize: Skin.text.brand
                font.weight: Skin.text.strong
            }
            Caption {
                Layout.leftMargin: Skin.space.md
                Layout.bottomMargin: Skin.space.md
                Layout.fillWidth: true
                text: menu.tree.path || ""
                font.pixelSize: Skin.text.caption
                color: Skin.colors.muted
                elide: Text.ElideMiddle
            }
            Separator {
                Layout.fillWidth: true
                Layout.bottomMargin: Skin.space.tool
            }
            Entry {
                objectName: "trees-open-editor"
                text: menu.labels.projectOpenEditor
                symbol: "code"
                onClicked: {
                    menu.close()
                    menu.shelf.choose(menu.tree)
                }
            }
            Entry {
                objectName: "trees-chat"
                text: menu.labels.treeNewChat
                symbol: "chat"
                readonly property bool supported: !!menu.session.chatScope(menu.tree)
                enabled: supported && menu.available && !menu.session.surface.host.context.writing
                description: supported ? text : menu.labels.treeChatProjectMain
                onClicked: {
                    menu.close()
                    menu.shelf.compose(menu.tree)
                }
            }
            Entry {
                objectName: "trees-git"
                text: menu.labels.projectViewChanges
                symbol: "split"
                onClicked: {
                    menu.close()
                    menu.shelf.choose(menu.tree, true)
                }
            }
            Separator {
                Layout.fillWidth: true
                Layout.topMargin: Skin.space.tool
                Layout.bottomMargin: Skin.space.tool
            }
            Entry {
                text: menu.reason ? menu.labels.treeCannotRemove : menu.labels.treeRemove
                objectName: "trees-remove"
                description: menu.reason || text
                symbol: menu.reason ? "lock" : "trash"
                ink: menu.reason ? Skin.colors.muted : Skin.colors.warn
                enabled: !menu.reason && !menu.session.writing && !menu.session.overview.busy
                opacity: 1
                onClicked: menu.confirmRemoval()
            }
            Caption {
                Layout.fillWidth: true
                Layout.leftMargin: Skin.space.md
                Layout.bottomMargin: Skin.space.sm
                visible: !!menu.reason
                color: Skin.colors.muted
                font.pixelSize: Skin.text.caption
                text: menu.reason
                wrapMode: Text.Wrap
                elide: Text.ElideNone
            }
        }
    }
}
