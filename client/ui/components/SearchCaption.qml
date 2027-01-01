import QtQuick
import "../theme"

Caption {
    required property var formatter
    required property string source
    required property string query
    property color highlightColor: Skin.colors.pending
    readonly property string marked: query ? formatter.markedCaption(source, query, highlightColor) : ""
    textFormat: marked ? Text.StyledText : Text.PlainText
    text: marked || source
}
