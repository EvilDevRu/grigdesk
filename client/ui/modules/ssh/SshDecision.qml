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
    readonly property var lines: ssh.commandLines
    property string lineId: ""
    readonly property bool choosing: lines.length > 0 && !lineId
    readonly property string command: lines.length
        ? lines.find(line => line.id === lineId)?.text || "" : ssh.proposal
    readonly property bool acceptable: screen.canInsert(command)
    readonly property bool canPaste: !ending && !ssh.busy && area.preview && area.online && acceptable
    property bool rejected: false
    property int insertKey: 0

    onCanPasteChanged: insertKey = 0
    onCommandChanged: insertKey = 0

    onLinesChanged: {
        lineId = ""
        rejected = false
    }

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
    // Возвращаем фокус терминалу только после отпускания Enter, иначе
    // автоповтор той же клавиши может выполнить вставленную команду.
    Keys.onPressed: event => {
        if (review.canPaste && !cancel.activeFocus && !(event.modifiers & ~Qt.KeypadModifier)
                && (event.key === Qt.Key_Return || event.key === Qt.Key_Enter)) {
            event.accepted = true
            if (!event.isAutoRepeat) {
                review.insertKey = event.key
            }
        }
    }
    Keys.onReleased: event => {
        if (review.insertKey && event.key === review.insertKey && !event.isAutoRepeat) {
            event.accepted = true
            review.insertKey = 0
            if (review.canPaste) {
                review.confirm()
            }
        }
    }
    onVisibleChanged: {
        insertKey = 0
        rejected = false
        if (visible) {
            if (ending) {
                cancel.forceActiveFocus()
            } else {
                review.forceActiveFocus()
            }
        }
    }

    /**
     * Вставляем проверенный текст только в указанную сессию. При смене
     * адресата или обрыве связи ничего не отправляем в новый терминал.
     */
    function confirm() {
        if (ending) {
            ssh.perform("close", {id: area.sessionId})
        } else if (canPaste) {
            if (screen.insert(command)) {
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
                Choice {
                    objectName: "ssh-line-choice"
                    visible: !review.ending && review.lines.length > 0
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    label: review.labels.sshChooseLine
                    items: review.lines
                    value: review.lineId
                    displayText: currentIndex < 0 ? label : currentText
                    onPicked: id => {
                        review.lineId = id
                        review.rejected = false
                        review.forceActiveFocus()
                    }
                }
                Caption {
                    objectName: "ssh-preview"
                    visible: !review.ending && review.acceptable
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: visible ? review.command : ""
                    font.family: Skin.text.mono
                    color: Skin.colors.accent
                    wrapMode: Text.WrapAnywhere
                    elide: Text.ElideNone
                }
                Caption {
                    visible: !review.choosing
                    Layout.fillWidth: true
                    text: review.ending ? review.labels.sshEndHint : !review.acceptable
                        ? review.labels.sshSingleLine : !review.area.online || review.rejected
                            ? review.labels.sshOffline : review.labels.sshInsertKeyHint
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
                        enabled: review.ending ? !review.ssh.busy : review.canPaste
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
