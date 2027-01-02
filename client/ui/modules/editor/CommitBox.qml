import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: box
    required property var session
    readonly property var git: session.git
    readonly property var labels: session.labels
    spacing: Skin.space.sm
    enabled: !session.writing && !!git.snapshot

    /**
     * При переходе через границу ListView фокус переходит самому списку.
     * Возвращаем его только если человек уже вводил сообщение в этой форме.
     */
    function moveTo(slot) {
        if (!slot || parent === slot) {
            return false
        }
        const typing = message.activeFocus
        parent = slot
        if (typing) {
            message.forceActiveFocus()
        }
        return typing
    }

    FieldSurface {
        Layout.fillWidth: true
        Layout.preferredHeight: Skin.sizes.heading + Skin.space.lg
        focused: message.activeFocus
        Flickable {
            id: scroll
            anchors.fill: parent
            anchors.margins: Skin.space.md
            clip: true
            contentHeight: message.height
            boundsBehavior: Flickable.StopAtBounds
            Caption {
                visible: message.length === 0
                width: parent.width
                text: box.labels.editorMessage
                color: Skin.colors.muted
            }
            TextEdit {
                id: message
                objectName: "editor-message"
                width: scroll.width
                height: Math.max(scroll.height, contentHeight)
                text: box.git.message
                wrapMode: TextEdit.Wrap
                textFormat: TextEdit.PlainText
                selectByMouse: true
                font.pixelSize: Skin.text.body
                color: Skin.colors.ink
                selectedTextColor: Skin.colors.accentInk
                selectionColor: Skin.colors.accent
                Accessible.name: box.labels.editorMessage
                onTextChanged: {
                    if (text !== box.git.message) {
                        box.git.message = text
                    }
                }
                onCursorRectangleChanged: {
                    const bottom = cursorRectangle.y + cursorRectangle.height
                    if (cursorRectangle.y < scroll.contentY) {
                        scroll.contentY = cursorRectangle.y
                    } else if (bottom > scroll.contentY + scroll.height) {
                        scroll.contentY = bottom - scroll.height
                    }
                }
            }
        }
    }
    RowLayout {
        Layout.fillWidth: true
        spacing: Skin.space.xs
        DeskButton {
            objectName: "editor-amend"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            symbol: box.git.amend ? "check" : "edit"
            text: box.labels.editorAmend
            enabled: !!box.git.log.length
            selected: box.git.amend
            flatStyle: true
            alignLeft: true
            font.pixelSize: Skin.text.caption
            onClicked: {
                box.git.amend = !box.git.amend
                const previous = box.git.snapshot.headMessage || ""
                if (box.git.amend && !message.text) {
                    box.git.message = previous
                } else if (!box.git.amend && message.text === previous) {
                    box.git.message = ""
                }
            }
        }
        DeskButton {
            visible: box.session.desk.localMode
            flatStyle: true
            symbol: "spark"
            description: box.labels.editorGenerate
            enabled: box.git.staged.length > 0
            onClicked: box.git.confirm("commit-message", "editorGenerate")
        }
    }
    DeskButton {
        objectName: "editor-commit"
        Layout.fillWidth: true
        symbol: "commit"
        text: box.labels.editorCommit + (box.git.staged.length ? " · " + box.git.staged.length : "")
        description: box.git.staged.length || box.git.amend ? text : box.labels.editorNoIndex
        primary: true
        enabled: !!message.text.trim() && (box.git.staged.length > 0 || box.git.amend)
        onClicked: box.git.confirm("commit", box.git.amend ? "editorAmend" : "editorCommit")
    }
}
