pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

GridLayout {
    id: access

    required property var ssh
    required property var labels
    required property bool offline

    readonly property bool pending: ssh.writingAccess && ssh.request?.id === ssh.sessionId
    readonly property bool unverified: !!ssh.failure || (!!ssh.accessError && ssh.loading)
    readonly property bool granted: ssh.live?.agentAllowed === true
    readonly property bool automatic: granted && ssh.live?.agentAutoApprove === true
    readonly property bool supportsApproval: typeof ssh.live?.agentAutoApprove === "boolean"
    readonly property string status: ssh.lost ? labels.sshEnded
        : offline ? labels.sshOffline
        : pending ? labels.sshAccessSaving
        : unverified ? labels.sshAccessUnknown
        : labels.sshAgentScope

    columns: width < Skin.limits.form ? 1 : 2
    columnSpacing: Skin.space.lg
    rowSpacing: Skin.space.micro

    component AccessOption: RowLayout {
        id: option

        required property bool approval
        readonly property string hint: approval
            ? access.labels.sshAutoApproveHint : access.labels.sshAgentHint

        Layout.fillWidth: true
        Layout.minimumWidth: 0
        Layout.preferredWidth: 1
        spacing: Skin.space.md
        ToolTip.visible: hover.hovered && toggle.visible
        ToolTip.text: Format.tooltip(hint)
        ToolTip.delay: Skin.motion.hint

        HoverHandler {
            id: hover
        }
        DeskToggle {
            id: toggle

            property var pressedSession: null

            objectName: option.approval ? "ssh-auto-approve" : "ssh-agent-access"
            visible: !!access.ssh.live
            enabled: access.ssh.available && !access.ssh.busy && (!option.approval || access.granted)
                && (checked || (!access.offline && !access.unverified))
            checked: option.approval ? access.automatic : access.granted
            label: option.approval ? access.labels.sshAutoApprove : access.labels.sshAgentCommands
            Accessible.checkable: true
            Accessible.description: option.hint
            onPressed: pressedSession = access.ssh.live
            onCanceled: pressedSession = null
            onClicked: {
                access.ssh.toggleAccess(pressedSession, option.approval)
                pressedSession = null
            }
        }
        Glyph {
            visible: !toggle.visible
            name: "info"
            size: Skin.sizes.iconSmall
            ink: Skin.colors.warn
        }
        ColumnLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.preferredWidth: 0
            spacing: Skin.space.micro

            Caption {
                objectName: option.approval ? "ssh-approval-label" : "ssh-access-label"
                visible: toggle.visible
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: toggle.label
                font.weight: Skin.text.strong
                fontSizeMode: Text.HorizontalFit
                minimumPixelSize: Skin.text.meta
                color: option.approval && !access.granted ? Skin.colors.muted : Skin.colors.ink
            }
            Caption {
                objectName: option.approval ? "ssh-approval-status" : "ssh-status"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: !option.approval ? access.status
                    : access.automatic ? access.labels.sshAutoApproveActive
                    : access.labels.sshAutoApproveScope
                font.pixelSize: Skin.text.caption
                fontSizeMode: Text.HorizontalFit
                minimumPixelSize: Skin.text.meta
                color: access.ssh.lost || access.offline || access.unverified || access.automatic
                    ? Skin.colors.warn : toggle.checked ? Skin.colors.pending : Skin.colors.muted
            }
        }
    }

    AccessOption {
        approval: false
    }
    AccessOption {
        visible: access.supportsApproval
        approval: true
    }
}
