import QtQuick
import "../../theme"

TextEdit {
    id: body
    required property var desk
    property string searchTerm: ""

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
        desk.readers.history.highlightMatches(textDocument, searchTerm, markColor, Skin.colors.accentInk)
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
        if (!desk.localMode) {
            return
        }
        if (link.startsWith("grigdesk-media:")) {
            desk.media.open(link)
        } else if (link.startsWith("grigdesk-result:")) {
            let path = ""
            try {
                path = decodeURIComponent(link.slice("grigdesk-result:".length))
            } catch (error) {
                path = ""
            }
            if (path) {
                resultRequested(path)
            } else {
                desk.events.problem("invalid", false)
            }
        } else if (!desk.readers.history.openWebLink(link)) {
            desk.events.problem("invalid", false)
        }
    }

    HoverHandler {
        enabled: body.selectByMouse
        cursorShape: body.hoveredLink && body.desk.localMode ? Qt.PointingHandCursor : Qt.IBeamCursor
    }
}
