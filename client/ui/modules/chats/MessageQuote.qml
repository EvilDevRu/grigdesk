pragma ComponentBehavior: Bound
import QtQuick
import "../../components"
import "../../theme"

Rectangle {
    id: quote
    required property var desk
    required property string messageSource
    property string searchTerm: ""
    required property var part
    signal resultRequested(string path)
    readonly property string tone: part.tone || ""
    readonly property color ink: tone === "Caution" ? Skin.colors.warn :
        tone === "Warning" ? Skin.colors.pending : tone === "Tip" ? Skin.colors.ok : Skin.colors.accent

    implicitHeight: content.implicitHeight + 2 * Skin.space.row
    color: Qt.alpha(ink, 0.06)
    radius: Skin.radius.md

    function prepareLayout() {
        content.forceLayout()
    }

    Rectangle {
        width: Skin.sizes.emphasis
        height: parent.height
        radius: Skin.radius.mark
        color: quote.ink
    }
    Column {
        id: content
        anchors.centerIn: parent
        width: Math.max(0, quote.width - Skin.space.panel * 2)
        spacing: Skin.space.sm
        Caption {
            visible: !!quote.tone
            width: parent.width
            text: quote.tone ? quote.desk.labels["chat" + quote.tone] : ""
            color: quote.ink
            font.weight: Skin.text.strong
        }
        MessageText {
            width: parent.width
            desk: quote.desk
            messageSource: quote.messageSource
            searchTerm: quote.searchTerm
            textFormat: TextEdit.RichText
            text: quote.part.html
            color: Skin.colors.soft
            onResultRequested: path => quote.resultRequested(path)
        }
    }
}
