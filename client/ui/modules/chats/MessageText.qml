import QtQuick
import "../../theme"

TextEdit {
    id: body
    required property var desk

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
    onLinkActivated: link => {
        if (!desk.localMode) {
            return
        }
        if (link.startsWith("grigdesk-media:")) {
            desk.media.open(link)
        } else if (!desk.readers.history.openWebLink(link)) {
            desk.events.problem("invalid", false)
        }
    }

    HoverHandler {
        cursorShape: body.hoveredLink && body.desk.localMode ? Qt.PointingHandCursor : Qt.IBeamCursor
    }
}
