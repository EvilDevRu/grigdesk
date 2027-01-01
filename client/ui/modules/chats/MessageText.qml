import QtQuick
import "../../services"
import "../../theme"

TextEdit {
    id: body
    required property var desk
    property string searchTerm: ""
    property alias messageSource: trigger.messageSource
    property alias blockLabel: trigger.blockLabel

    font.family: Skin.text.family
    font.weight: Skin.text.regular
    font.pixelSize: desk.appearance.size
    color: Skin.colors.ink
    readOnly: true
    selectByMouse: true
    wrapMode: TextEdit.Wrap
    textFormat: TextEdit.PlainText
    selectionColor: Skin.colors.accent
    selectedTextColor: Skin.colors.accentInk
    signal resultRequested(string path)

    readonly property color markColor: Skin.colors.pending

    /**
     * Дожидаемся загрузки разметки и синтаксической подсветки. При уходе
     * на другой результат пустая строка снимает только поисковые метки.
     */
    function updateMatches() {
        desk.markdown.highlightMatches(textDocument, searchTerm, markColor, Skin.colors.accentInk)
    }

    onSearchTermChanged: Qt.callLater(updateMatches)
    onTextChanged: {
        if (searchTerm) {
            Qt.callLater(updateMatches)
        }
    }
    onMarkColorChanged: {
        if (searchTerm) {
            Qt.callLater(updateMatches)
        }
    }

    onLinkActivated: link => {
        if (trigger.menu?.visible) {
            return
        }
        const article = /^#\/help\/([a-z][a-z0-9-]*)(?:#([^\s#]*))?$/.exec(link)
        if (article) {
            desk.events.openGuide(article[1], article[2] || "")
            return
        }
        if (!desk.localMode) {
            return
        }
        if (link.startsWith("grigdesk-media:")) {
            desk.media.open(link)
        } else if (link.startsWith("grigdesk-result:")) {
            const path = Format.chatFilePath(link)
            if (path) {
                resultRequested(path)
            } else {
                desk.events.problem("invalid", false)
            }
        } else if (!desk.readers.history.openWebLink(link)) {
            desk.events.problem("invalid", false)
        }
    }

    TextMenuTrigger {
        id: trigger
        menu: body.desk.textMenu
    }
    Keys.onPressed: event => event.accepted = trigger.handle(event)

    HoverHandler {
        enabled: body.selectByMouse
        cursorShape: body.hoveredLink && (body.desk.localMode || body.hoveredLink.startsWith("#/help/"))
            ? Qt.PointingHandCursor : Qt.IBeamCursor
    }
}
