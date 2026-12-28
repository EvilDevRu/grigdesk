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
    readonly property bool inlineAddress: !live && width >= Skin.limits.panel
    readonly property bool shared: live && !!record.agentAllowed
    readonly property bool showEdit: Skin.touch || hovered || visualFocus || add.visualFocus
        || edit.hovered || edit.visualFocus

    // У всех профилей одна сетка независимо от длины текста и наличия кнопки «+».
    // Адрес занимает остаток строки или всю вторую строку в узкой панели.
    readonly property int nameWidth: Math.round(width / 4)
    readonly property int roleWidth: Math.round(width / 6)

    objectName: (live ? "ssh-session-" : "ssh-profile-") + record.id
    enabled: !pane.ssh.busy || pane.ssh.probing
    height: inlineAddress ? Math.max(Skin.sizes.shortRow, Skin.sizes.button) : Skin.sizes.row
    leftPadding: Skin.space.md
    rightPadding: live ? Skin.space.lg : Skin.space.xs
    topPadding: 0
    bottomPadding: 0
    Accessible.name: title + " · " + record.role + " · " + detail
        + (shared ? " · " + pane.labels.sshAgentOn : "")
    Accessible.checked: selected
    ToolTip.visible: hovered && !edit.hovered && !add.hovered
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
                visible: row.live || row.connected
                size: Skin.sizes.iconTitle
                name: "terminal"
                ink: Skin.colors.ok
            }
        }
        GridLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            columns: row.inlineAddress ? 2 : 1
            columnSpacing: Skin.space.lg
            rowSpacing: Skin.space.micro

            RowLayout {
                Layout.fillWidth: !row.inlineAddress
                Layout.minimumWidth: 0
                Layout.preferredWidth: row.inlineAddress ? row.nameWidth + spacing + row.roleWidth : -1
                spacing: Skin.space.md

                Caption {
                    id: name
                    objectName: "ssh-row-name"
                    Layout.fillWidth: !row.inlineAddress
                    Layout.minimumWidth: 0
                    Layout.preferredWidth: row.inlineAddress ? row.nameWidth : -1
                    Layout.maximumWidth: row.inlineAddress ? row.nameWidth
                        : Math.ceil(implicitWidth) + Skin.space.hairline
                    text: row.title
                    font.weight: row.live ? Skin.text.strong : Skin.text.medium
                    font.pixelSize: row.live && row.width >= Skin.limits.form
                        ? Skin.text.label : Skin.text.body
                    color: row.selected ? Skin.colors.accent : Skin.colors.ink
                    elide: Text.ElideMiddle
                }
                RoleBadge {
                    id: role
                    objectName: "ssh-row-role"
                    Layout.maximumWidth: row.inlineAddress ? row.roleWidth : row.width * 0.32
                    role: row.record.role
                }
                Item {
                    visible: row.shared || row.inlineAddress
                    Layout.fillWidth: true
                    Layout.preferredWidth: 0
                }
                Glyph {
                    visible: row.shared
                    name: "shield"
                    size: Skin.sizes.iconSmall
                    ink: Skin.colors.pending
                }
            }
            RowLayout {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                spacing: Skin.space.md
                Caption {
                    id: address
                    objectName: "ssh-row-address"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: row.detail
                    font.family: Skin.text.mono
                    font.pixelSize: Skin.text.caption
                    color: Skin.colors.muted
                    elide: Text.ElideMiddle
                }
                Caption {
                    visible: row.live
                    text: row.live ? Format.time(row.record.openedAt) : ""
                    font.pixelSize: Skin.text.caption
                    color: Skin.colors.muted
                }
            }
        }
        RowLayout {
            visible: !row.live
            Layout.leftMargin: Skin.space.xs
            spacing: 0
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
            Item {
                implicitWidth: Skin.sizes.button
                implicitHeight: Skin.sizes.button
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
}
