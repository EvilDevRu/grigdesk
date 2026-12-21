pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Popup {
    id: sheet
    required property var page
    property int repoIndex: -1
    readonly property var repo: repoIndex < 0 ? null : session.copies[repoIndex]
    readonly property var labels: page.labels
    readonly property var session: page.session
    readonly property bool mobile: parent.width / Skin.zoom < Skin.limits.sheet
    readonly property bool writable: session.writable && !!repo && !repo.fixed
    readonly property string project: session.selected
    readonly property string summary: !repo ? project : [repo.branch, page.changeLabel(repo)]
        .filter(Boolean).join("  ·  ")
    readonly property bool editor: page.canEdit(repo)
    objectName: "project-actions"

    parent: Overlay.overlay
    scale: Skin.zoom
    transformOrigin: Item.TopLeft
    width: mobile ? parent.width / scale : Skin.sizes.projectActions + Skin.space.gutter * 2
    height: Math.min(parent.height / scale, content.implicitHeight + 2 * padding)
    x: (parent.width - width * scale) / 2
    y: (parent.height - height * scale) / (mobile ? 1 : 2)
    modal: true
    focus: true
    padding: mobile ? Skin.space.xl : Skin.space.section
    closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutside
    background: PopupSurface {
        radius: Skin.radius.dialog
        bottomLeftRadius: sheet.mobile ? 0 : radius
        bottomRightRadius: bottomLeftRadius
    }
    Overlay.modal: Rectangle { color: Skin.colors.modalShade }
    onOpened: scroll.contentY = 0

    component Action: DeskButton {
        Layout.fillWidth: true
        flatStyle: true
        alignLeft: true
        implicitHeight: Skin.sizes.menuItem
    }

    contentItem: Flickable {
        id: scroll
        contentHeight: content.implicitHeight
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: ScrollBar {}
        ColumnLayout {
            id: content
            width: scroll.width
            spacing: Skin.space.sm
            Rectangle {
                visible: sheet.mobile
                Layout.alignment: Qt.AlignHCenter
                color: Qt.alpha(Skin.colors.muted, 0.4)
                implicitWidth: Skin.sizes.button
                implicitHeight: Skin.space.xs
                radius: Skin.radius.xs
            }
            RowLayout {
                Layout.fillWidth: true
                spacing: Skin.space.md
                Glyph {
                    name: sheet.repo ? "opened" : "folder"
                    ink: Skin.colors.accent
                    size: Skin.sizes.iconAction
                }
                Caption {
                    text: sheet.repo?.key || sheet.page.title
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    font.pixelSize: Skin.text.panelTitle
                    font.weight: Skin.text.strong
                }
                Badge {
                    visible: !!sheet.repo?.primary
                    labelText: sheet.labels.projectPrimary
                }
                DeskButton {
                    symbol: "close"
                    objectName: "project-actions-close"
                    description: sheet.labels.close
                    flatStyle: true
                    onClicked: sheet.close()
                }
            }
            RowLayout {
                Layout.fillWidth: true
                visible: !!sheet.repo
                spacing: Skin.space.md
                Caption {
                    text: sheet.repo?.dir || ""
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    color: Skin.colors.soft
                    wrapMode: Text.Wrap
                    elide: Text.ElideNone
                }
                DeskButton {
                    flatStyle: true
                    symbol: "copy"
                    description: sheet.labels.copy
                    onClicked: sheet.page.host.reader.copy(sheet.repo.dir)
                }
            }
            Caption {
                Layout.fillWidth: true
                text: sheet.summary
                wrapMode: Text.Wrap
                color: sheet.repo?.files ? Skin.colors.pending : Skin.colors.muted
            }
            Caption {
                visible: !!sheet.repo?.fixed
                Layout.fillWidth: true
                text: sheet.labels.projectLocked
                font.pixelSize: Skin.text.caption
                wrapMode: Text.Wrap
                color: Skin.colors.muted
            }
            Separator {
                Layout.fillWidth: true
                Layout.topMargin: Skin.space.md
            }
            Action {
                visible: !sheet.session.archive && (!sheet.repo || sheet.repo.saved)
                objectName: "project-action-chat"
                symbol: "chat"
                text: sheet.repo ? sheet.labels.projectFolderChat : sheet.labels.projectChats
                enabled: sheet.repo ? sheet.page.canChat(sheet.repo) : !sheet.page.host.context.writing
                onClicked: {
                    sheet.close()
                    if (sheet.repo) {
                        sheet.page.chat(sheet.repo)
                    } else {
                        sheet.page.host.events.projectChats(sheet.project)
                    }
                }
            }
            Action {
                visible: !!sheet.repo && !sheet.session.archive && sheet.repo.saved
                enabled: sheet.editor
                objectName: "project-action-editor"
                symbol: "code"
                text: sheet.labels.projectOpenEditor
                onClicked: {
                    sheet.close()
                    sheet.page.openEditor(sheet.repo)
                }
            }
            Action {
                visible: sheet.editor && !!sheet.repo?.files
                objectName: "project-action-changes"
                symbol: "split"
                text: sheet.labels.projectViewChanges
                onClicked: {
                    sheet.close()
                    sheet.page.openEditor(sheet.repo, true)
                }
            }
            Action {
                visible: sheet.session.writable && !!sheet.repo && !sheet.repo.primary
                objectName: "project-action-primary"
                symbol: "star"
                text: sheet.labels.projectSetPrimary
                onClicked: {
                    sheet.page.form.choose(sheet.repo.key)
                    sheet.close()
                }
            }
            Action {
                visible: sheet.writable
                objectName: "project-action-edit"
                symbol: "edit"
                text: sheet.labels.projectEditFolder
                onClicked: {
                    sheet.close()
                    sheet.page.editRepo(sheet.repo)
                }
            }
            Action {
                visible: sheet.writable
                objectName: "project-action-remove"
                symbol: "minus"
                text: sheet.labels.projectRemoveFolder
                ink: Skin.colors.warn
                onClicked: {
                    const index = sheet.repo.index
                    sheet.close()
                    sheet.session.prompt.show(text, sheet.labels.projectRemoveHint, text,
                        () => sheet.page.form.remove(index))
                }
            }
            Action {
                visible: !sheet.repo
                symbol: "refresh"
                text: sheet.labels.projectRefresh
                onClicked: {
                    sheet.close()
                    sheet.session.guard(() => sheet.session.load())
                }
            }
            Action {
                visible: !sheet.repo
                symbol: "file"
                text: sheet.labels.projectPassport
                onClicked: {
                    sheet.close()
                    sheet.session.showTab(1)
                }
            }
            Action {
                visible: !sheet.repo
                symbol: "routes"
                objectName: "project-action-lifecycle"
                text: sheet.session.archive
                    ? sheet.labels.projectLinksDelete : sheet.labels.projectLinksArchive
                onClicked: {
                    sheet.close()
                    sheet.session.showTab(2)
                }
            }
        }
    }
}
