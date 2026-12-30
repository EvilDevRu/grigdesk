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
    readonly property alias nameWidth: name.width
    readonly property string detail: pane.address(record)
    readonly property bool inlineAddress: width >= Skin.limits.panel
    readonly property bool narrow: width < Skin.limits.form
    readonly property bool stacked: !narrow && !inlineAddress
    readonly property bool shared: live && record.agentAllowed === true
    readonly property bool showEdit: Skin.touch || hovered || visualFocus || add.visualFocus
        || edit.hovered || edit.visualFocus

    objectName: (live ? "ssh-session-" : "ssh-profile-") + record.id
    enabled: !pane.ssh.busy || pane.ssh.probing
    height: inlineAddress ? Math.max(Skin.sizes.shortRow, Skin.sizes.button) : Skin.sizes.row
    leftPadding: Skin.space.md
    rightPadding: 0
    topPadding: 0
    bottomPadding: 0
    Accessible.name: title + " · " + record.role + " · " + detail
        + (shared ? " · " + accessBadge.description : "")
    Accessible.checked: selected
    ToolTip.visible: hovered && !edit.hovered && !add.hovered && !accessBadge.hovered
        && (name.truncated || role.truncated || address.truncated)
    ToolTip.text: Format.tooltip(Accessible.name)
    ToolTip.delay: Skin.motion.hint

    background: ActionSurface {
        control: row
        selected: row.selected
        idle: row.live ? Qt.alpha(Skin.colors.ok, 0.075) : "transparent"
        radius: Skin.radius.card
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
        spacing: 0
        Item {
            Layout.rightMargin: Skin.space.inlineGap
            implicitWidth: Skin.sizes.avatarSmall
            implicitHeight: implicitWidth
            Glyph {
                anchors.centerIn: parent
                size: Skin.sizes.iconTitle
                name: row.live || row.connected ? "terminal" : "server"
                ink: row.live || row.connected ? Skin.colors.ok : Skin.colors.muted
            }
        }
        GridLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            columns: row.inlineAddress ? 3 : 2
            columnSpacing: Skin.space.inlineGap
            rowSpacing: Skin.space.micro

            // На средней ширине блок имени и адреса делит место с ролью в пропорции 3 к 2.
            // В узкой панели адрес занимает всю вторую строку.
            Caption {
                id: name
                objectName: "ssh-row-name"
                Layout.fillWidth: !row.inlineAddress
                Layout.minimumWidth: 0
                Layout.preferredWidth: row.inlineAddress ? Math.round(row.availableWidth / 4) : 3
                text: row.title
                font.weight: row.live ? Skin.text.strong : Skin.text.medium
                font.pixelSize: row.live && !row.narrow ? Skin.text.label : Skin.text.body
                color: row.selected ? Skin.colors.accent : Skin.colors.ink
                elide: Text.ElideMiddle
            }
            Item {
                Layout.rowSpan: row.stacked ? 2 : 1
                Layout.fillWidth: row.stacked
                Layout.minimumWidth: 0
                Layout.preferredWidth: row.stacked ? 2 : Math.round(row.availableWidth / (row.narrow ? 4 : 6))
                implicitHeight: role.implicitHeight

                RoleBadge {
                    id: role
                    objectName: "ssh-row-role"
                    width: Math.min(implicitWidth, parent.width)
                    role: row.record.role
                }
            }
            Caption {
                id: address
                objectName: "ssh-row-address"
                Layout.columnSpan: row.narrow ? 2 : 1
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Layout.preferredWidth: 0
                text: row.detail
                font.family: Skin.text.mono
                font.pixelSize: Skin.text.caption
                color: Skin.colors.muted
                elide: Text.ElideMiddle
            }
        }
        // Место для действий и статусов постоянно, в том числе при наведении.
        // Плюс и время занимают одну колонку, правка и щит — соседнюю.
        Item {
            Layout.leftMargin: Skin.space.xs
            implicitWidth: Skin.sizes.button
            implicitHeight: Skin.sizes.button
            Caption {
                objectName: "ssh-row-time"
                anchors.centerIn: parent
                visible: row.live
                text: row.live ? Format.time(row.record.openedAt) : ""
                font.pixelSize: Skin.text.caption
                color: Skin.colors.muted
            }
            DeskButton {
                id: add
                objectName: "ssh-new-session-" + row.record.id
                visible: row.connected
                symbol: "plus"
                ink: Skin.colors.accent
                description: row.pane.labels.newConnectionSession
                flatStyle: true
                onClicked: row.pane.ssh.probe(row.record)
            }
        }
        Item {
            implicitWidth: Skin.sizes.button
            implicitHeight: Skin.sizes.button
            SshAccessBadge {
                id: accessBadge
                objectName: "ssh-row-shield"
                anchors.centerIn: parent
                session: row.live ? row.record : null
                labels: row.pane.labels
            }
            DeskButton {
                id: edit
                objectName: "ssh-edit-" + row.record.id
                visible: !row.live && row.showEdit
                symbol: "edit"
                flatStyle: true
                description: row.pane.labels.sshEdit
                onClicked: row.pane.edit(row.record)
            }
        }
    }
}
