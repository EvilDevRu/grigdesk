pragma ComponentBehavior: Bound

import QtQuick
import "../../components"
import "../../services"
import "../../theme"

ActionMenu {
    id: menu

    required property var desk
    required property Composer composer
    readonly property var labels: desk.labels

    property TextEdit field: null
    property bool draft: false
    property string selection: ""
    property string message: ""
    property string block: ""
    property string blockLabel: ""
    property string address: ""
    property bool path: false

    readonly property string quote: selection || message
    readonly property bool canQuote: !draft && composer.visible && !composer.posting && !!quote.trim()

    objectName: "chatTextMenu"
    implicitWidth: Skin.sizes.contextMenuWidth + Skin.space.gutter

    /**
     * Адрес из разметки важнее подписи. Если ссылки нет, ищем URL в видимом
     * тексте, в том числе внутри строчного кода. Qt возвращает ближайшую позицию
     * даже в пустом месте справа, поэтому проверяем границы буквы.
     */
    function linkAt(input, point, position, cursor) {
        const href = input.linkAt(point.x, point.y)
        if (href) {
            return href
        }

        const pos = point.x < cursor.x ? position - 1 : position
        if (pos < 0 || pos >= input.length || point.y < cursor.y || point.y > cursor.y + cursor.height) {
            return ""
        }

        return Format.webLinkAt(input.getText(0, input.length), pos)
    }

    /**
     * Один экземпляр на переписку. Снимаем текст до передачи фокуса меню,
     * чтобы фоновое обновление ответа не подменило выделение или адрес.
     */
    function show(trigger, point, keyboard) {
        const input = trigger.input
        const position = input.positionAt(point.x, point.y)
        const cursor = input.positionToRectangle(position)
        const link = linkAt(input, point, position, cursor)

        // При вставке заменяем выделение. Без выделения точку вставки
        // задаёт указатель, а вызов с клавиатуры сохраняет курсор.
        if (trigger.draft && !keyboard && !input.selectedText) {
            input.cursorPosition = position
        }

        draft = trigger.draft
        selection = input.selectedText.replace(/[\u2028\u2029]/g, "\n")
        message = trigger.messageSource
        blockLabel = trigger.blockLabel
        block = !blockLabel ? "" : input.textFormat === TextEdit.PlainText
            ? input.text : input.getText(0, input.length)
        path = link.startsWith("grigdesk-")
        address = path ? Format.chatFilePath(link) : link

        field = input
        openAt(input, point, keyboard, cursor)
    }

    function copy(text) {
        desk.readers.history.copy(text)
        close()
    }

    onFieldChanged: {
        if (!field && visible) {
            close()
        }
    }
    onClosed: {
        field = null
        draft = false
        selection = ""
        message = ""
        block = ""
        blockLabel = ""
        address = ""
        path = false
    }
    Connections {
        target: menu.draft ? menu.field : null
        function onTextChanged() {
            menu.close()
        }
    }
    Binding {
        target: menu.field
        when: !!menu.field
        property: "persistentSelection"
        value: true
    }
    Shortcut {
        sequences: [StandardKey.Copy]
        enabled: menu.visible && !!menu.selection
        onActivated: menu.copy(menu.selection)
    }

    ActionMenuItem {
        objectName: "text-menu-copy"
        visible: !!menu.selection
        symbol: "copy"
        text: menu.labels.chatCopySelection
        shortcutText: Commands.copyText
        onClicked: menu.copy(menu.selection)
    }
    ActionMenuItem {
        objectName: "text-menu-link"
        visible: !!menu.address
        symbol: menu.path ? "file" : "link"
        text: menu.path ? menu.labels.chatResultCopyPath : menu.labels.chatCopyLink
        detail: menu.address
        onClicked: menu.copy(menu.address)
    }
    ActionMenuItem {
        objectName: "text-menu-block"
        visible: !!menu.block
        symbol: "copy"
        text: menu.blockLabel
        onClicked: menu.copy(menu.block)
    }
    ActionMenuItem {
        objectName: "text-menu-message"
        visible: !!menu.message
        symbol: "chat"
        text: menu.labels.chatCopyMessage
        onClicked: menu.copy(menu.message)
    }
    ActionMenuSeparator {
        visible: menu.canQuote
    }
    ActionMenuItem {
        objectName: "text-menu-quote"
        visible: menu.canQuote
        symbol: "quote"
        text: menu.selection ? menu.labels.chatQuoteSelection : menu.labels.chatQuoteMessage
        onClicked: {
            const text = menu.quote
            menu.close()
            menu.composer.quote(text)
        }
    }
    ActionMenuItem {
        objectName: "text-menu-cut"
        visible: menu.draft && !!menu.selection && !menu.composer.posting
        symbol: "edit"
        text: menu.labels.editorCut
        onClicked: {
            menu.field.cut()
            menu.close()
        }
    }
    ActionMenuItem {
        objectName: "text-menu-paste"
        visible: menu.draft && !menu.composer.posting
        symbol: "paste"
        text: menu.labels.editorPaste
        onClicked: {
            const input = menu.field
            menu.close()
            input.forceActiveFocus()
            menu.composer.pasteClipboard()
        }
    }
    ActionMenuItem {
        objectName: "text-menu-select"
        visible: menu.draft && !!menu.field?.length
        symbol: "selectRow"
        text: menu.labels.editorSelect
        onClicked: {
            const input = menu.field
            menu.close()
            input.forceActiveFocus()
            input.selectAll()
        }
    }
}
