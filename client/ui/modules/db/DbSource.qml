pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import GrigDesk.Editor 1.0
import "../../components"
import "../../services"
import "../../theme"

TextArea {
    id: source
    property string extension: "sql"
    readonly property bool light: Skin.colors.light

    padding: Skin.space.md
    readOnly: true
    textFormat: TextEdit.PlainText
    wrapMode: TextEdit.Wrap
    selectByMouse: true
    color: Skin.colors.ink
    selectionColor: Skin.colors.accent
    selectedTextColor: Skin.colors.accentInk
    font.family: Skin.text.mono
    font.pixelSize: Skin.text.body
    placeholderTextColor: Skin.colors.muted
    background: FieldSurface {
        focused: source.activeFocus
    }

    // Подсветка использует тот же документ, что и редактор файлов.
    // Содержимое не записывается на диск, гиперссылки не активируются.
    function attach() {
        if (tools && textDocument) {
            tools.attach(textDocument, "query." + extension, light)
        }
    }

    Component.onCompleted: attach()
    onLightChanged: attach()
    onExtensionChanged: attach()
    SourceDocument {
        id: tools
    }
}
