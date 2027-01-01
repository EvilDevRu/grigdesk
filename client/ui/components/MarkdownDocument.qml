import QtQuick
import "../theme"

// Текст целиком доступен для выделения. Экран сам обрабатывает linkActivated
// и выбирает, какие ссылки можно открыть в данном документе.
TextEdit {
    id: body
    required property var formatter
    required property string source
    property bool formatted: true
    property real leading: 0
    property color linkColor: Skin.colors.accent
    property var documentStyle: ({})

    readOnly: true
    selectByMouse: true
    wrapMode: TextEdit.Wrap
    textFormat: formatted ? TextEdit.RichText : TextEdit.PlainText
    text: formatted && source
        ? formatter.documentHtml(source, font.pixelSize, linkColor, leading, documentStyle) : source
    font.pixelSize: Skin.text.label
    font.family: Skin.text.family
    color: Skin.colors.ink
    selectionColor: Skin.colors.accent
    selectedTextColor: Skin.colors.accentInk

    HoverHandler {
        cursorShape: body.hoveredLink ? Qt.PointingHandCursor : Qt.IBeamCursor
    }
}
