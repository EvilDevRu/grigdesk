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
    readonly property var chat: desk.selected || ({})
    readonly property bool starting: desk.start.composing
    readonly property bool queued: !!desk.start.queued
    readonly property bool commandDraft: starting && !!commands.token
    readonly property bool small: width < Skin.limits.conversation
    readonly property bool expanded: !small && desk.profile.composerExpanded
    readonly property bool slim: width < (desk.voice.available
        ? Skin.limits.voiceTools : Skin.limits.textTools)
    readonly property bool editable: desk.session.canEditOptions
    readonly property alias modelButton: modelButton
    readonly property bool immediate: desk.session.canClarify(draft.files)
    // Подсказка уточнения или очереди видна в описании кнопки отправки: строка
    // над кнопками меняет высоту поля, а ход и его таймер показывает лента.
    readonly property string actionText: immediate ? labels.chatNoteSend
        : desk.session.working ? labels.chatQueueSend : labels.send
    readonly property string notice: !desk.connected ? labels.disconnectHint
        : queued ? labels.chatDraftQueued
        : commandDraft ? labels.chatDraftCommand
        : starting ? "" : !desk.session.canSend ? labels.oldServer
        : desk.voice.recording ? labels.recording
        : desk.voice.transcribing ? labels.transcribing
        : desk.session.checkingNote ? labels.chatNoteChecking : commands.blocked
    readonly property string chatId: desk.draftId
    readonly property var draft: desk.drafts.get(chatId)
    readonly property var draftImages: draft.files.filter(Format.isChatImage)
    property int previewIndex: -1
    property var pasteTarget: null
    readonly property bool posting: desk.session.posting
    readonly property bool canSend: canPost && !commands.blocked
        && (!commands.visible || commands.current >= 0)
    readonly property bool canPost: !queued && !desk.voice.busy
        && (starting ? desk.connected && !desk.start.failure && !commandDraft : desk.session.canPost)
        && pasteTarget?.key !== desk.drafts.key(chatId)
        && (!!input.text.trim() || draft.files.length > 0)

    radius: small ? Skin.radius.message : Skin.radius.composer
    color: Skin.colors.panel
    border.color: input.activeFocus ? Skin.colors.editorFocus : Skin.colors.editorLine
    // В обычном режиме высота следует содержимому: текст занимает от одной до трёх
    // строк, вложения, уведомление и панель кнопок — свою высоту. Поле растёт вверх,
    // потому что в Conversation его нижний край закреплён. Развёрнутое поле сохраняет
    // прежнюю фиксированную высоту и отдаёт лишнее место тексту через fillHeight.
    readonly property int inset: small ? Skin.space.compact : Skin.space.itemInset
    // Кнопка разворачивания стоит поверх правого верхнего угла поля: полосу
    // прокрутки сдвигаем левее неё, чтобы элементы не перекрывались.
    readonly property bool expandShown: !small && !draft.files.length
    readonly property real scrollShift: expandShown
        ? expand.width + Skin.space.md + Skin.space.micro - inset : 0
    /**
     * Высота строки берётся из фактической раскладки документа: Qt округляет её до
     * целых пикселей, поэтому FontMetrics давал бы заметную ошибку. lineCount считает
     * визуальные строки, то есть учитывает и автоматический перенос по ширине.
     */
    readonly property real lineHeight: input.contentHeight / Math.max(1, input.lineCount)
    readonly property real textHeight: Math.min(input.implicitHeight,
        Math.ceil(lineHeight * 3) + input.topPadding + input.bottomPadding)
    implicitHeight: expanded
        ? Skin.sizes.expandedComposer + (draft.files.length ? Skin.sizes.attachments : 0)
            + (notice ? Skin.sizes.noticeLine : 0)
        : grid.implicitHeight + inset * 2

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
        if (starting) {
            desk.start.submit()
        } else {
            commands.send()
        }
    }

    function focusDraft() {
        input.forceActiveFocus()
    }

    /**
     * Картинка из буфера и расшифровка могут завершиться после создания.
     * Переадресуем только начатые для данного черновика операции.
     */
    function moveDraft(from, to) {
        if (pasteTarget?.key === desk.drafts.key(from)) {
            pasteTarget = {id: to, key: desk.drafts.key(to)}
        }
        if (desk.voice.destination === from) {
            desk.voice.destination = to
        }
    }

    /**
     * Сохраняем в черновике ровно ту строку, которую отправляем. Квитанция
     * не затрёт другой текст, если человек успел изменить его в соседнем окне.
     */
    function replaceInput(value) {
        input.text = value
        input.cursorPosition = input.length
        input.forceActiveFocus()
    }

    CommandMenu {
        id: commands
        field: input
        desk: composer.desk
        hasFiles: composer.draft.files.length > 0
        canPost: composer.canPost
        onInsert: value => composer.replaceInput(value)
        onSubmit: (value, slashCommand, userCommand) => {
            if (input.text !== value) {
                composer.replaceInput(value)
            }
            const fields = {text: value, files: composer.draft.files}
            if (slashCommand) {
                fields.slashCommand = slashCommand
            }
            if (userCommand) {
                fields.userCommand = userCommand
            }
            composer.desk.session.perform("send", fields)
        }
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

    /**
     * Запоминаем черновик до фонового кодирования PNG. Без изображения
     * вставка остаётся обычным текстом на месте курсора.
     */
    function pasteClipboard() {
        if (pasteTarget) {
            return
        }
        if (chatId && desk.readers.history.pasteImage(composer)) {
            pasteTarget = {id: chatId, key: desk.drafts.key(chatId)}
        } else {
            input.paste()
        }
    }

    Connections {
        target: composer.desk.readers.history

        /**
         * При смене машины освобождаем готовый файл, иначе добавляем его
         * в исходный черновик, даже если пользователь уже выбрал другой чат.
         */
        function onImagePasted(owner, file, error) {
            if (owner !== composer) {
                return
            }

            const paste = composer.pasteTarget
            const drafts = composer.desk.drafts
            composer.pasteTarget = null

            if (!paste || paste.key !== drafts.key(paste.id)) {
                target.releasePastedImage(file)
            } else if (error) {
                composer.desk.events.problem(error, false)
            } else if (!drafts.attachPasted(paste.id, file, target)) {
                target.releasePastedImage(file)
                composer.desk.events.problem("fileLimit", false)
            }
        }
    }

    /**
     * Неотправленное изображение открывается галереей над полем ввода, а не
     * удаляется. Удаление остаётся у отдельного крестика рядом с именем.
     * Стрелки галереи перебирают только картинки текущего черновика.
     */
    function openPreview(path) {
        previewIndex = draftImages.indexOf(path)
    }

    function closePreview() {
        previewIndex = -1
        input.forceActiveFocus()
    }

    onDraftChanged: {
        sync()

        if (previewIndex >= draftImages.length) {
            previewIndex = -1
        }
    }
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

    // В узком окне контекст и остановка хода занимают правый край строки текста.
    // Под ними у диктовки и отправки остаются свои места даже во время ответа.
    GridLayout {
        id: grid
        anchors.fill: parent
        anchors.margins: composer.inset
        columns: composer.small ? 4 : 3
        rowSpacing: Skin.space.tool
        columnSpacing: composer.small ? Skin.space.micro : Skin.space.xs
        ListView {
            Layout.row: 0
            Layout.column: 0
            Layout.columnSpan: grid.columns
            Layout.fillWidth: true
            Layout.preferredHeight: Math.max(Skin.sizes.sendButton, Skin.sizes.button)
            visible: count > 0
            clip: true
            orientation: ListView.Horizontal
            model: composer.draft.files
            spacing: Skin.space.sm
            delegate: RowLayout {
                id: chip
                required property string modelData
                required property int index
                readonly property bool picture: Format.isChatImage(modelData)
                width: Math.min(implicitWidth, ListView.view.width)
                spacing: Skin.space.xs
                DeskButton {
                    objectName: chip.picture ? "attachmentPreview" : "attachmentFile"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: composer.filename(chip.modelData)
                    description: chip.picture
                        ? composer.labels.chatImageOpen + " · " + text
                        : composer.labels.removeFile + " · " + text
                    symbol: chip.picture ? "image" : "close"
                    thumbnail: chip.picture ? chip.modelData : ""
                    iconSize: chip.picture ? Skin.sizes.attachmentThumb : Skin.sizes.iconButton
                    selected: true
                    enabled: !composer.posting
                    onClicked: {
                        if (chip.picture) {
                            composer.openPreview(chip.modelData)
                        } else {
                            composer.desk.drafts.detach(composer.chatId, chip.index)
                        }
                    }
                }
                DeskButton {
                    objectName: "attachmentRemove"
                    visible: chip.picture
                    flatStyle: true
                    symbol: "close"
                    description: composer.labels.removeFile
                    enabled: !composer.posting
                    onClicked: composer.desk.drafts.detach(composer.chatId, chip.index)
                }
            }
        }
        ScrollView {
            id: area
            // Текстовая область не тянет поле на прежнюю фиксированную высоту:
            // предпочтительная высота — от одной до трёх строк, а fillHeight нужен
            // только для развёрнутого поля, где лишнее место отдаётся тексту.
            // Прокрутку за курсором ведёт сам ScrollView по изменению курсора и
            // размера текста, поэтому поле не прокручивается принудительно в конец.
            Layout.row: 1
            Layout.column: 0
            Layout.columnSpan: 3
            Layout.fillWidth: true
            Layout.fillHeight: composer.expanded
            Layout.alignment: Qt.AlignVCenter
            Layout.minimumWidth: 0
            Layout.preferredHeight: composer.textHeight
            Layout.minimumHeight: Math.ceil(composer.lineHeight)
                + input.topPadding + input.bottomPadding
            contentWidth: availableWidth
            clip: true
            ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
            // В стиле Basic полоса сама не загорается при отключённой горизонтальной:
            // показываем вертикальную только при переполнении, поверх правого поля.
            ScrollBar.vertical.active: area.contentHeight > area.height
            ScrollBar.vertical.x: area.width - ScrollBar.vertical.width - composer.scrollShift

            TextArea {
                id: input
                objectName: "input"
                placeholderText: composer.slim ? composer.labels.writeShort : composer.labels.write
                Accessible.name: composer.labels.write
                rightPadding: composer.expandShown ? Skin.space.gutter + Skin.space.xs
                    : composer.small ? Skin.space.sm : Skin.space.gutter
                leftPadding: Skin.space.sm
                topPadding: Skin.space.xs
                placeholderTextColor: Skin.colors.muted
                color: Skin.colors.ink
                selectedTextColor: Skin.colors.accentInk
                selectionColor: Skin.colors.accent
                wrapMode: TextEdit.Wrap
                // На сенсорных платформах редактор не держит мышиный захват: иначе
                // Flickable не забирает касание с перетаскиванием. На компьютере
                // выделение текста мышью остаётся доступным.
                selectByMouse: !Skin.touch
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
                TextMenuTrigger {
                    id: textActions
                    menu: composer.desk.textMenu
                    draft: true
                }
                // Поле само принимает ShortcutOverride стандартных клавиш, поэтому
                // вставка разбирается здесь: изображение уходит в черновик, текст — в поле.
                Keys.onPressed: event => {
                    if (textActions.handle(event) || commands.handle(event)) {
                        event.accepted = true
                    } else if (event.matches(StandardKey.Paste) && !composer.posting) {
                        event.accepted = true
                        composer.pasteClipboard()
                    }
                }
            }
        }
        Caption {
            visible: !!composer.notice
            Layout.row: 2
            Layout.column: 0
            Layout.columnSpan: grid.columns
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.sm
            color: Skin.colors.muted
            font.pixelSize: Skin.text.caption
            text: composer.notice
        }
        RowLayout {
            Layout.row: 3
            Layout.column: 0
            Layout.columnSpan: composer.small ? 2 : 1
            Layout.fillWidth: true
            spacing: composer.small ? Skin.space.micro : Skin.space.xs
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
            Caption {
                objectName: "draftModel"
                visible: composer.starting
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                color: Skin.colors.soft
                font.pixelSize: Skin.text.caption
                text: composer.desk.catalog.key(composer.desk.start.options?.modelRef)
                    || composer.desk.start.wanted || composer.labels.auto
                elide: Text.ElideMiddle
            }
            ChatSummary {
                id: modelButton
                objectName: "options"
                visible: !composer.starting
                kind: "model"
                host: composer
            }
            ChatSummary {
                objectName: "tuning"
                kind: "tuning"
                host: composer
            }
            ChatSummary {
                objectName: "permissions"
                kind: "access"
                host: composer
            }
            Item { Layout.fillWidth: true }
        }
        RowLayout {
            Layout.row: composer.small ? 1 : 3
            Layout.column: composer.small ? 3 : 1
            Layout.alignment: Qt.AlignRight | Qt.AlignVCenter
            spacing: Skin.space.xs
            ContextButton {
                visible: !composer.starting && (!composer.desk.voice.recording || !composer.small)
                desk: composer.desk
                brief: composer.width < Skin.limits.context
                iconOnly: composer.small && composer.desk.session.canStop
            }
            DeskButton {
                objectName: "cancelDictation"
                visible: composer.desk.voice.recording
                flatStyle: true
                symbol: "close"
                description: composer.labels.cancelDictation
                onClicked: composer.desk.voice.cancel()
            }
            DeskButton {
                objectName: "stopTurn"
                visible: composer.desk.session.canStop
                symbol: "stop"
                description: composer.labels.stop
                enabled: composer.desk.connected && !composer.posting
                onClicked: composer.desk.session.follow("stop")
            }
        }
        RowLayout {
            Layout.row: 3
            Layout.column: 2
            Layout.columnSpan: composer.small ? 2 : 1
            Layout.alignment: Qt.AlignRight | Qt.AlignVCenter
            spacing: Skin.space.sm
            DeskButton {
                objectName: "voice"
                visible: composer.desk.voice.available
                selected: true
                iconSize: Skin.sizes.iconAction
                implicitHeight: Skin.sizes.sendButton
                ink: composer.desk.voice.recording ? Skin.colors.warn : Skin.colors.accent
                enabled: composer.desk.connected && !composer.desk.voice.transcribing && !composer.posting
                symbol: composer.desk.voice.recording ? "stop" : "mic"
                description: composer.desk.voice.recording
                    ? composer.labels.stopDictation : composer.labels.mic
                onClicked: composer.desk.voice.toggle()
            }
            DeskButton {
                objectName: "send"
                focusPolicy: Qt.TabFocus
                primary: true
                iconSize: Skin.sizes.iconAction
                implicitHeight: Skin.sizes.sendButton
                symbol: composer.queued ? "close" : composer.desk.session.waitingToSend ? "clock" : "up"
                description: composer.queued ? composer.labels.chatDraftCancel
                    : composer.desk.session.waitingToSend ? composer.labels.chatSendAfterTuning
                    : composer.actionText
                    + " · " + Commands.send(composer.desk.prefs.ctrl)
                    + (composer.desk.localMode ? "" : " · " + composer.labels.demoSend)
                enabled: composer.queued || composer.canSend
                onClicked: {
                    if (composer.queued) {
                        composer.desk.start.queued = null
                    } else {
                        composer.send()
                    }
                }
            }
        }
    }
    DeskButton {
        id: expand
        objectName: "expandInput"
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.margins: Skin.space.md
        visible: composer.expandShown
        symbol: composer.expanded ? "minus" : "maximize"
        iconSize: Skin.sizes.iconDetail
        implicitHeight: 27
        description: composer.expanded ? composer.labels.collapse : composer.labels.expand
        flatStyle: true
        onClicked: composer.desk.profile.composerExpanded = !composer.expanded
    }
}
