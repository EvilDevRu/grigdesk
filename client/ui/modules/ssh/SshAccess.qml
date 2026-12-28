pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

RowLayout {
    id: access

    required property var ssh
    required property var labels
    required property bool offline

    readonly property bool pending: ssh.writingAccess && ssh.request?.id === ssh.sessionId
    readonly property bool unverified: !!ssh.failure || (!!ssh.accessError && ssh.loading)

    spacing: Skin.space.md
    ToolTip.visible: hover.hovered && toggle.visible && status.text !== hint.text
    ToolTip.text: Format.tooltip(labels.sshAgentHint)
    ToolTip.delay: Skin.motion.hint

    HoverHandler {
        id: hover
    }
    DeskToggle {
        id: toggle

        property var pressedSession: null

        objectName: "ssh-agent-access"
        visible: !!access.ssh.live
        enabled: access.ssh.available && !access.ssh.busy
            && (checked || (!access.offline && !access.unverified))
        checked: access.ssh.live?.agentAllowed === true
        label: access.labels.sshAgentCommands
        Accessible.checkable: true
        Accessible.description: access.labels.sshAgentHint
        onPressed: pressedSession = access.ssh.live
        onCanceled: pressedSession = null
        onClicked: {
            access.ssh.toggleAccess(pressedSession)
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
            visible: toggle.visible
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: toggle.label
            font.weight: Skin.text.strong
            fontSizeMode: Text.HorizontalFit
            minimumPixelSize: Skin.text.meta
        }
        Caption {
            id: status
            objectName: "ssh-status"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: access.ssh.lost ? access.labels.sshEnded
                : access.offline ? access.labels.sshOffline
                : access.pending ? access.labels.sshAccessSaving
                : access.unverified ? access.labels.sshAccessUnknown
                : hint.advanceWidth <= width ? hint.text : access.labels.sshAgentScope
            font.pixelSize: Skin.text.caption
            fontSizeMode: Text.HorizontalFit
            minimumPixelSize: Skin.text.meta
            color: access.ssh.lost || access.offline || access.unverified ? Skin.colors.warn
                : toggle.checked ? Skin.colors.pending : Skin.colors.muted
            TextMetrics {
                id: hint
                text: access.labels.sshAgentHint
                font: status.font
            }
        }
    }
}
