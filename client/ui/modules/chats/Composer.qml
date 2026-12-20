pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Dialogs
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: composer
    required property var desk
    required property var labels
    property bool expanded: false
    readonly property var chat: desk.selected || ({})
    readonly property bool small: width < 525
    readonly property bool slim: width < (voice.visible ? 410 : 328)
    readonly property bool editable: desk.session.editable
    readonly property var modelInfo: desk.session.modelInfo
    readonly property string mode: desk.localMode
        ? modelInfo?.modes?.find(m => m.id === chat.mode)?.label || chat.mode || labels.mode
        : chat.mode === "read" && small ? labels.readShort : labels[chat.mode] || labels.mode
    readonly property string details: labels.speed + " · "
        + (labels[chat.speed] || chat.speed || labels.defaults)
        + "\n" + labels.effort + " · " + (labels[chat.effort] || chat.effort || labels.defaults)
    readonly property string notice: !desk.session.canSend ? labels.oldServer
        : desk.voice.recording ? labels.recording
        : desk.voice.transcribing ? labels.transcribing : desk.session.turn ? labels.running : ""
    readonly property string chatId: desk.chatId
    readonly property var draft: desk.drafts.get(chatId)
    readonly property bool posting: desk.session.posting
    readonly property bool canSend: desk.session.canPost && !desk.voice.busy
        && (!!input.text.trim() || draft.files.length > 0)

    radius: small ? 15 : 17
    color: Skin.panel
    border.color: input.activeFocus ? Qt.alpha(Skin.accent, 0.68) : Qt.alpha(Skin.accent, 0.32)
    implicitHeight: (expanded ? 232 : small ? 104 : 114) + Skin.step * 8
        + (draft.files.length ? 42 : 0) + (notice ? 22 : 0)

    /**
     * Черновик привязан к идентификатору, а не к позиции строки. Смена беседы
     * и поздний ответ на отправку в другой чат не должны затирать текст.
     */
    function sync() {
        if (input.text !== draft.text) {
            input.text = draft.text
            input.cursorPosition = input.length
        }
    }

    /**
     * Enter и Ctrl+Enter соответствуют настройкам клиента. Составной ввод
     * и Shift+Enter остаются у редактора, в том числе с экранной клавиатурой.
     */
    function submitKey(event) {
        const ctrl = !!(event.modifiers & Qt.ControlModifier)
        if (!input.inputMethodComposing && !(event.modifiers & Qt.ShiftModifier)
                && ctrl === desk.prefs.ctrl) {
            event.accepted = true
            if (canSend) {
                send()
            }
        } else {
            event.accepted = false
        }
    }

    function send() {
        desk.session.perform("send", {text: input.text, files: draft.files})
    }

    function filename(value) {
        try {
            return decodeURIComponent(value.split("/").pop())
        } catch (error) {
            return value.split("/").pop()
        }
    }

    onDraftChanged: sync()
    FileDialog {
        id: picker
        title: composer.labels.addFile
        fileMode: FileDialog.OpenFiles
        onAccepted: {
            if (!composer.desk.drafts.attach(composer.chatId, selectedFiles)) {
                composer.desk.events.problem("fileLimit", false)
            }
        }
    }

    ColumnLayout {
        anchors.fill: parent
        anchors.margins: composer.small ? 7 : 11
        spacing: 5
        ListView {
            Layout.fillWidth: true
            Layout.preferredHeight: 36
            visible: count > 0
            clip: true
            orientation: ListView.Horizontal
            model: composer.draft.files
            spacing: 6
            delegate: DeskButton {
                required property string modelData
                required property int index
                text: composer.filename(modelData).slice(0, 25)
                description: composer.labels.removeFile
                symbol: "close"
                selected: true
                enabled: !composer.posting
                onClicked: composer.desk.drafts.detach(composer.chatId, index)
            }
        }
        ScrollView {
            id: area
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 25
            contentWidth: availableWidth
            clip: true
            TextArea {
                id: input
                objectName: "input"
                placeholderText: composer.labels.write
                rightPadding: !composer.small ? 32 : 6
                leftPadding: 6
                topPadding: 4
                placeholderTextColor: Skin.muted
                color: Skin.ink
                selectedTextColor: Skin.onAccent
                selectionColor: Skin.accent
                wrapMode: TextEdit.Wrap
                selectByMouse: true
                textFormat: TextEdit.PlainText
                font.pixelSize: composer.desk.appearance.size
                readOnly: composer.posting
                background: Item {}
                onTextChanged: {
                    if (composer.chatId && text !== composer.draft.text) {
                        composer.desk.drafts.put(composer.chatId, text, composer.draft.files)
                    }
                }
                Keys.onReturnPressed: event => composer.submitKey(event)
                Keys.onEnterPressed: event => composer.submitKey(event)
            }
        }
        Caption {
            visible: !!composer.notice
            Layout.fillWidth: true
            Layout.leftMargin: 6
            color: Skin.muted
            font.pixelSize: 12
            text: composer.notice
        }
        RowLayout {
            Layout.fillWidth: true
            spacing: composer.small ? 1 : 4
            DeskButton {
                objectName: "attach"
                symbol: "clip"
                iconSize: 20
                ink: Skin.soft
                description: composer.labels.addFile
                flatStyle: true
                enabled: !composer.posting
                onClicked: picker.open()
            }
            Rectangle {
                visible: !composer.small
                color: Skin.line
                implicitHeight: 16
                implicitWidth: 1
                Layout.leftMargin: 6
                Layout.rightMargin: 6
            }
            DeskButton {
                objectName: "options"
                Layout.maximumWidth: composer.small ? 132 : 226
                Layout.minimumWidth: 38
                flatStyle: true
                symbol: composer.slim ? "" : "spark"
                leftPadding: composer.slim ? 3 : 7
                dropdown: !composer.slim
                font.pixelSize: composer.small ? 12 : 13
                text: composer.chat.modelRef?.model || composer.chat.model || composer.labels.model
                description: composer.labels.model + " · " + text
                ink: Skin.ink
                enabled: composer.editable
                onClicked: composer.desk.options("options")
            }
            DeskButton {
                objectName: "permissions"
                Layout.maximumWidth: composer.small ? 110 : 184
                Layout.minimumWidth: Skin.button
                flatStyle: true
                symbol: composer.slim && voice.visible ? "" : "shield"
                leftPadding: composer.slim ? 3 : 7
                dropdown: !composer.small
                font.pixelSize: composer.small ? 12 : 13
                text: composer.mode
                description: composer.labels.mode + " · " + composer.mode
                ink: composer.chat.mode === "auto" ? Skin.accents[3] : Skin.soft
                enabled: composer.editable
                onClicked: composer.desk.options("options")
            }
            DeskButton {
                objectName: "tuning"
                visible: !composer.small
                flatStyle: true
                symbol: "options"
                description: composer.details
                enabled: composer.editable
                onClicked: composer.desk.options("options")
            }
            Item { Layout.fillWidth: true }
            ContextButton {
                visible: !composer.desk.voice.recording || !composer.small
                desk: composer.desk
                brief: composer.width < 645
            }
            DeskButton {
                visible: composer.desk.voice.recording
                flatStyle: true
                symbol: "close"
                description: composer.labels.cancel
                onClicked: composer.desk.voice.cancel()
            }
            DeskButton {
                id: voice
                objectName: "voice"
                visible: composer.desk.voice.available
                flatStyle: true
                ink: composer.desk.voice.recording ? Skin.warn : Skin.soft
                enabled: !composer.desk.voice.transcribing && !composer.posting
                symbol: composer.desk.voice.recording ? "stop" : "mic"
                description: composer.desk.voice.recording ? composer.labels.stop : composer.labels.mic
                onClicked: composer.desk.voice.toggle()
            }
            DeskButton {
                objectName: "send"
                primary: true
                iconSize: 21
                implicitHeight: Skin.touch ? 44 : 36
                symbol: composer.desk.session.running ? "stop" : "up"
                description: composer.desk.session.running ? composer.labels.stop : composer.labels.send
                    + (composer.desk.prefs.ctrl ? " · Ctrl + Enter" : " · Enter")
                    + (composer.desk.localMode ? "" : " · " + composer.labels.demoSend)
                enabled: composer.desk.session.running || composer.canSend
                onClicked: {
                    if (composer.desk.session.running) {
                        composer.desk.session.follow("stop")
                    } else {
                        composer.send()
                    }
                }
            }
        }
    }
    DeskButton {
        objectName: "expandInput"
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.margins: 8
        visible: !composer.small && !composer.draft.files.length
        symbol: composer.expanded ? "minus" : "maximize"
        iconSize: 14
        implicitHeight: 27
        description: composer.expanded ? composer.labels.collapse : composer.labels.expand
        flatStyle: true
        onClicked: composer.expanded = !composer.expanded
    }
}
