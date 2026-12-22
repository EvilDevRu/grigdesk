pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Dialogs
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Rectangle {
    id: composer
    required property var desk
    required property var labels
    property bool expanded: false
    readonly property var chat: desk.selected || ({})
    readonly property bool small: width < Skin.limits.conversation
    readonly property bool slim: width < (voice.visible ? Skin.limits.voiceTools : Skin.limits.textTools)
    readonly property bool editable: desk.session.editable
    readonly property var modelInfo: desk.session.modelInfo
    readonly property var displayModel: desk.session.displayModel
    readonly property string mode: desk.localMode
        ? modelInfo?.modes?.find(m => m.id === chat.mode)?.label || chat.mode || labels.mode
        : chat.mode === "read" && small ? labels.readShort : labels[chat.mode] || labels.mode
    readonly property string details: labels.speed + " · "
        + (labels[chat.speed] || chat.speed || labels.defaults)
        + "\n" + labels.effort + " · " + (labels[chat.effort] || chat.effort || labels.defaults)
    readonly property string notice: !desk.connected ? labels.disconnectHint
        : !desk.session.canSend ? labels.oldServer
        : desk.voice.recording ? labels.recording
        : desk.voice.transcribing ? labels.transcribing : desk.session.turn ? labels.running : ""
    readonly property string chatId: desk.chatId
    readonly property var draft: desk.drafts.get(chatId)
    readonly property bool posting: desk.session.posting
    readonly property bool canSend: desk.session.canPost && !desk.voice.busy
        && (!!input.text.trim() || draft.files.length > 0)

    radius: small ? Skin.radius.message : Skin.radius.composer
    color: Skin.colors.panel
    border.color: input.activeFocus ? Skin.colors.editorFocus : Skin.colors.editorLine
    implicitHeight: (expanded ? Skin.sizes.expandedComposer
        : small ? Skin.sizes.compactComposer : Skin.sizes.composer)
        + (draft.files.length ? Skin.sizes.attachments : 0) + (notice ? Skin.sizes.noticeLine : 0)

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
        if (Commands.submits(event.modifiers, input.inputMethodComposing, desk.prefs.ctrl)) {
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

    /**
     * Цитата дополняет черновик того же чата, не теряя исходный текст и файлы.
     * До явной отправки человек может изменить или удалить любую строку.
     */
    function quote(source) {
        desk.drafts.quote(chatId, source)
        input.forceActiveFocus()
        input.cursorPosition = input.length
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
        anchors.margins: composer.small ? Skin.space.compact : Skin.space.itemInset
        spacing: Skin.space.tool
        ListView {
            Layout.fillWidth: true
            Layout.preferredHeight: 36
            visible: count > 0
            clip: true
            orientation: ListView.Horizontal
            model: composer.draft.files
            spacing: Skin.space.sm
            delegate: DeskButton {
                required property string modelData
                required property int index
                width: Math.min(implicitWidth, ListView.view.width)
                text: composer.filename(modelData)
                description: composer.labels.removeFile + " · " + text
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
                rightPadding: !composer.small ? Skin.space.gutter : Skin.space.sm
                leftPadding: Skin.space.sm
                topPadding: Skin.space.xs
                placeholderTextColor: Skin.colors.muted
                color: Skin.colors.ink
                selectedTextColor: Skin.colors.accentInk
                selectionColor: Skin.colors.accent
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
            Layout.leftMargin: Skin.space.sm
            color: Skin.colors.muted
            font.pixelSize: Skin.text.caption
            text: composer.notice
        }
        RowLayout {
            Layout.fillWidth: true
            spacing: composer.small ? Skin.space.hairline : Skin.space.xs
            DeskButton {
                objectName: "attach"
                symbol: "clip"
                iconSize: Skin.sizes.iconTitle
                ink: Skin.colors.soft
                description: composer.labels.addFile
                flatStyle: true
                enabled: !composer.posting
                onClicked: picker.open()
            }
            Separator {
                vertical: true
                visible: !composer.small
                Layout.leftMargin: Skin.space.sm
                Layout.rightMargin: Skin.space.sm
            }
            DeskButton {
                objectName: "options"
                Layout.maximumWidth: composer.small ? 132 : 226
                Layout.minimumWidth: 38
                flatStyle: true
                id: modelButton
                leftPadding: composer.slim ? Skin.space.tiny : Skin.space.compact
                dropdown: !composer.slim
                font.pixelSize: composer.small ? Skin.text.caption : Skin.text.body
                text: composer.displayModel?.name || composer.chat.modelRef?.model || composer.chat.model
                    || composer.labels.model
                description: composer.labels.model + " · " + text
                contentItem: RowLayout {
                    spacing: Skin.space.sm
                    ProviderIcon {
                        objectName: "composerProvider"
                        provider: composer.chat.modelRef?.provider || composer.displayModel?.provider || ""
                        providerColor: composer.displayModel?.providerColor || ""
                        size: Skin.sizes.icon
                    }
                    Caption {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        visible: !composer.slim || modelButton.width >= Skin.sizes.avatar * 2
                        text: modelButton.text
                        font.pixelSize: modelButton.font.pixelSize
                    }
                    Glyph {
                        visible: modelButton.dropdown
                        name: "arrow"
                        size: Skin.sizes.iconArrow
                        ink: modelButton.ink
                    }
                }
                ink: Skin.colors.ink
                enabled: composer.editable
                onClicked: composer.desk.options("options")
            }
            DeskButton {
                objectName: "permissions"
                Layout.maximumWidth: composer.small ? 110 : 184
                Layout.minimumWidth: Skin.sizes.button
                flatStyle: true
                symbol: composer.slim && voice.visible ? "" : "shield"
                leftPadding: composer.slim ? Skin.space.tiny : Skin.space.compact
                dropdown: !composer.small
                font.pixelSize: composer.small ? Skin.text.caption : Skin.text.body
                text: composer.mode
                description: composer.labels.mode + " · " + composer.mode
                ink: composer.chat.mode === "auto" ? Skin.colors.pending : Skin.colors.soft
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
                brief: composer.width < Skin.limits.context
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
                ink: composer.desk.voice.recording ? Skin.colors.warn : Skin.colors.soft
                enabled: composer.desk.connected && !composer.desk.voice.transcribing && !composer.posting
                symbol: composer.desk.voice.recording ? "stop" : "mic"
                description: composer.desk.voice.recording ? composer.labels.stop : composer.labels.mic
                onClicked: composer.desk.voice.toggle()
            }
            DeskButton {
                objectName: "send"
                primary: true
                iconSize: Skin.sizes.iconAction
                implicitHeight: Skin.sizes.sendButton
                symbol: composer.desk.session.running ? "stop" : "up"
                description: composer.desk.session.running ? composer.labels.stop : composer.labels.send
                    + " · " + Commands.send(composer.desk.prefs.ctrl)
                    + (composer.desk.localMode ? "" : " · " + composer.labels.demoSend)
                enabled: composer.desk.connected && (composer.desk.session.running || composer.canSend)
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
        anchors.margins: Skin.space.md
        visible: !composer.small && !composer.draft.files.length
        symbol: composer.expanded ? "minus" : "maximize"
        iconSize: Skin.sizes.iconDetail
        implicitHeight: 27
        description: composer.expanded ? composer.labels.collapse : composer.labels.expand
        flatStyle: true
        onClicked: composer.expanded = !composer.expanded
    }
}
