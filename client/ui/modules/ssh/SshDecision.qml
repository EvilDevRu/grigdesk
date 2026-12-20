pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: review
    required property var area
    required property var screen
    readonly property var labels: area.labels
    readonly property var ssh: area.ssh
    readonly property bool ending: area.ending
    readonly property bool acceptable: screen.canInsert(ssh.proposal)
    property bool rejected: false

    color: Skin.colors.modalShade
    Keys.onShortcutOverride: event => {
        if (event.key === Qt.Key_Escape) {
            event.accepted = true
        }
    }
    Keys.onEscapePressed: {
        if (!review.ssh.busy) {
            review.area.dismiss()
        }
    }
    onVisibleChanged: {
        rejected = false
        if (visible) {
            cancel.forceActiveFocus()
        }
    }

    /**
     * Вставляем проверенный текст только в указанную сессию. При смене
     * адресата или обрыве связи ничего не отправляем в новый терминал.
     */
    function confirm() {
        if (ending) {
            ssh.perform("close", {id: area.sessionId})
        } else if (area.online && area.preview && acceptable) {
            if (screen.insert(ssh.proposal)) {
                area.dismiss()
            } else {
                rejected = true
            }
        }
    }

    MouseArea {
        anchors.fill: parent
        onClicked: {
            if (!review.ssh.busy) {
                review.area.dismiss()
            }
        }
    }
    Rectangle {
        anchors.centerIn: parent
        width: Math.min(Skin.sizes.sshDirectory + Skin.sizes.formField, parent.width - Skin.space.section)
        height: Math.min(body.implicitHeight + Skin.space.gutter, parent.height - Skin.space.section)
        radius: Skin.radius.dialog
        color: Skin.colors.panel
        border.color: Skin.colors.line

        MouseArea {
            anchors.fill: parent
        }
        Flickable {
            anchors.fill: parent
            anchors.margins: Skin.space.xl
            contentHeight: body.implicitHeight
            contentWidth: width
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            ScrollBar.vertical: ScrollBar {}
            ColumnLayout {
                id: body
                width: parent.width
                spacing: Skin.space.lg
                Caption {
                    Layout.fillWidth: true
                    text: review.ending ? review.labels.sshEndTitle : review.labels.sshReview
                    font.pixelSize: Skin.text.label
                    font.weight: Skin.text.strong
                    wrapMode: Text.Wrap
                    elide: Text.ElideNone
                }
                Caption {
                    objectName: "ssh-destination"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: review.area.session ? review.area.pane.title(review.area.session) + " · "
                        + review.area.session.role + "\n" + review.area.pane.address(review.area.session) : ""
                    color: Skin.colors.soft
                    wrapMode: Text.WrapAnywhere
                    elide: Text.ElideNone
                }
                Caption {
                    objectName: "ssh-preview"
                    visible: !review.ending && review.acceptable
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: visible ? review.ssh.proposal : ""
                    font.family: Skin.text.mono
                    color: Skin.colors.accent
                    wrapMode: Text.WrapAnywhere
                    elide: Text.ElideNone
                }
                Caption {
                    Layout.fillWidth: true
                    text: review.ending ? review.labels.sshEndHint : !review.acceptable
                        ? review.labels.sshSingleLine : !review.area.online || review.rejected
                            ? review.labels.sshOffline : review.labels.sshInsertHint
                    font.pixelSize: Skin.text.caption
                    color: review.ending || !review.acceptable ? Skin.colors.warn : Skin.colors.soft
                    wrapMode: Text.Wrap
                    elide: Text.ElideNone
                }
                StateMessage {
                    Layout.fillWidth: true
                    visible: review.ending && !!review.ssh.issue
                    labels: review.labels
                    failure: review.ssh.issue
                }
                RowLayout {
                    Layout.fillWidth: true
                    spacing: Skin.space.sm
                    DeskButton {
                        id: cancel
                        objectName: "ssh-cancel-decision"
                        Layout.fillWidth: true
                        text: review.labels.cancel
                        enabled: !review.ssh.busy
                        onClicked: review.area.dismiss()
                    }
                    DeskButton {
                        objectName: "ssh-confirm"
                        Layout.fillWidth: true
                        enabled: !review.ssh.busy
                            && (review.ending || review.acceptable && review.area.online)
                        text: review.ending ? review.labels.sshEnd : review.labels.sshInsert
                        primary: !review.ending
                        ink: review.ending ? Skin.colors.warn : Skin.colors.accentInk
                        onClicked: review.confirm()
                    }
                }
            }
        }
    }
}
