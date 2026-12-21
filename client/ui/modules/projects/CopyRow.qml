pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"
import "../../services"

AbstractButton {
    id: row
    required property var repo
    required property var panel
    required property bool last
    readonly property bool mobile: panel.mobile
    readonly property bool narrow: panel.narrow
    readonly property bool main: repo.primary
    readonly property bool known: repo.files !== undefined
    readonly property bool failed: ["missing", "file", "denied", "timeout"].includes(repo.state)
    readonly property string path: repo.dir
    readonly property string branch: repo.branch || "—"
    readonly property string status: panel.page.changeLabel(repo)
    readonly property var labels: panel.page.labels
    horizontalPadding: Skin.space.lg
    rightPadding: Skin.space.md
    verticalPadding: 0

    Accessible.name: [repo.key, path, branch, status].join(" ")
    onClicked: row.panel.page.showActions(row.repo)
    ToolTip.text: Format.tooltip([path, branch, status].join(" · "))
    ToolTip.visible: hovered
    ToolTip.delay: Skin.motion.hint

    background: ActionSurface {
        control: row
        selected: row.panel.page.selectedRepo?.key === row.repo.key
        radius: Skin.radius.button
        Separator {
            visible: !row.last
            width: parent.width
            y: parent.height - height
            color: Qt.alpha(Skin.colors.line, 0.77)
        }
    }

    component Branch: RowLayout {
        Layout.fillWidth: false
        spacing: Skin.space.md
        Glyph {
            name: "branch"
            ink: Skin.colors.muted
            size: Skin.sizes.iconSmall
        }
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: row.branch
            font.pixelSize: Skin.text.caption
            font.family: Skin.text.mono
            color: Skin.colors.soft
        }
    }
    component Change: RowLayout {
        Layout.fillWidth: false
        spacing: Skin.space.md
        Item {
            visible: !!row.repo.files
            implicitWidth: Skin.sizes.iconSmall
            implicitHeight: Skin.sizes.iconSmall
            Dot {
                anchors.centerIn: parent
                color: Skin.colors.pending
            }
        }
        Glyph {
            visible: !row.repo.files
            name: row.known ? "check" : "info"
            size: Skin.sizes.iconSmall
            ink: row.known ? Skin.colors.ok : row.failed ? Skin.colors.warn : Skin.colors.muted
        }
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: row.status
            color: row.failed ? Skin.colors.warn : row.repo.files ? Skin.colors.pending : Skin.colors.muted
            font.pixelSize: Skin.text.body
            font.weight: row.repo.files ? Skin.text.medium : Skin.text.regular
        }
    }
    contentItem: RowLayout {
        spacing: Skin.space.lg
        Glyph {
            visible: !row.narrow
            name: row.main ? "opened" : "folder"
            ink: row.main ? Skin.colors.accent : Skin.colors.muted
            size: Skin.sizes.icon
        }
        ColumnLayout {
            spacing: row.mobile ? Skin.space.xs : Skin.space.micro
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            RowLayout {
                Layout.fillWidth: true
                spacing: Skin.space.md
                Caption {
                    text: row.repo.key
                    Layout.minimumWidth: 0
                    font.pixelSize: row.mobile ? Skin.text.brand : Skin.text.label
                    font.weight: Skin.text.strong
                }
                Badge {
                    visible: row.main
                    labelText: row.labels.projectPrimary
                }
                Glyph {
                    visible: row.repo.fixed
                    name: "lock"
                    size: Skin.sizes.iconDetail
                    ink: Skin.colors.muted
                }
                Item { Layout.fillWidth: true }
            }
            Caption {
                text: row.path
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                font.pixelSize: Skin.text.caption
                color: Skin.colors.muted
                elide: Text.ElideMiddle
            }
            RowLayout {
                visible: row.mobile
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Layout.alignment: Qt.AlignLeft
                Layout.topMargin: Skin.space.micro
                spacing: Skin.space.lg
                Branch {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    visible: !!row.repo.branch
                }
                Change {
                    Layout.minimumWidth: 0
                    Layout.fillWidth: true
                    Layout.maximumWidth: row.repo.branch ? Skin.sizes.projectChanges : row.width
                }
            }
        }
        Branch {
            visible: !row.mobile
            Layout.preferredWidth: row.panel.branchWidth
        }
        Change {
            visible: !row.mobile
            Layout.preferredWidth: row.panel.changesWidth
        }
        RowLayout {
            spacing: Skin.space.md
            Layout.fillWidth: false
            Layout.preferredWidth: row.panel.actionsWidth
            DeskButton {
                visible: !row.narrow && !row.panel.session.archive
                objectName: "project-edit-" + row.repo.key
                enabled: row.panel.page.canEdit(row.repo)
                onClicked: row.panel.page.openEditor(row.repo)
                flatStyle: true
                symbol: "code"
                description: row.labels.projectOpenEditor
            }
            DeskButton {
                flatStyle: true
                symbol: "more"
                description: row.labels.projectCopyActions
                onClicked: row.panel.page.showActions(row.repo)
            }
        }
    }
}
