pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

ItemDelegate {
    id: row
    required property var pane
    required property var record
    required property bool live
    required property bool selected
    required property bool connected
    readonly property string title: live ? pane.title(record) : record.label
    readonly property string detail: pane.address(record)
    readonly property bool showEdit: !live && (hovered || edit.hovered || visualFocus || Skin.touch)

    objectName: (live ? "ssh-session-" : "ssh-profile-") + record.id
    enabled: !pane.ssh.busy || pane.ssh.probing
    height: Skin.sizes.row
    leftPadding: Skin.space.lg
    rightPadding: Skin.space.xs
    topPadding: 0
    bottomPadding: 0
    Accessible.name: title + " · " + record.role + " · " + detail
    Accessible.checked: selected

    background: ActionSurface {
        control: row
        selected: row.selected
        radius: Skin.radius.menuItem
        Rectangle {
            visible: row.selected
            anchors.verticalCenter: parent.verticalCenter
            width: Skin.sizes.mark
            height: parent.height / 2
            color: Skin.colors.accent
            radius: Skin.radius.mark
        }
    }
    contentItem: RowLayout {
        spacing: Skin.space.inlineGap
        Glyph {
            size: Skin.sizes.iconButton
            name: row.live || row.connected ? "terminal" : "server"
            ink: row.live || row.connected ? Skin.colors.ok : row.selected || row.hovered
                ? Skin.colors.accent : Skin.colors.muted
        }
        ColumnLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.xs
            RowLayout {
                Layout.fillWidth: true
                spacing: Skin.space.md
                Caption {
                    Layout.minimumWidth: 0
                    Layout.preferredWidth: Math.ceil(implicitWidth) + Skin.space.hairline
                    text: row.title
                    font.weight: Skin.text.strong
                    color: row.selected ? Skin.colors.accent : Skin.colors.ink
                }
                RoleBadge {
                    Layout.maximumWidth: row.width * 0.32
                    role: row.record.role
                }
                Item {
                    Layout.fillWidth: true
                }
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: row.detail + (row.live ? "  ·  " + Format.time(row.record.openedAt) : "")
                font.pixelSize: Skin.text.caption
                color: Skin.colors.muted
            }
        }
        DeskButton {
            objectName: "ssh-new-session-" + row.record.id
            visible: row.connected
            symbol: "plus"
            ink: Skin.colors.accent
            description: row.pane.labels.newConnectionSession
            flatStyle: true
            onClicked: row.pane.ssh.probe(row.record)
        }
        Item {
            visible: !row.live || !!row.record.agentAllowed
            implicitWidth: Skin.sizes.button
            implicitHeight: Skin.sizes.button
            Glyph {
                anchors.centerIn: parent
                visible: !row.showEdit
                name: row.live ? "shield" : "arrow"
                rotation: row.live || row.selected ? 0 : -90
                size: Skin.sizes.iconDetail
                ink: row.live ? Skin.colors.pending : Skin.colors.muted
            }
            DeskButton {
                id: edit
                objectName: "ssh-edit-" + row.record.id
                visible: row.showEdit
                symbol: "edit"
                flatStyle: true
                description: row.pane.labels.sshEdit
                onClicked: row.pane.edit(row.record)
            }
        }
    }
}
