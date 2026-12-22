pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../services"
import "../theme"

RowLayout {
    id: heading

    required property string title
    property string symbol: ""
    property bool compact: false
    property bool multiline: false

    Layout.fillWidth: false
    spacing: Skin.space.md

    Glyph {
        visible: !!heading.symbol
        name: heading.symbol
        size: Skin.sizes.iconTitle
        ink: Skin.colors.accent
    }
    Caption {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        Layout.maximumHeight: Skin.sizes.headingRow - 2 * Skin.space.xs
        text: heading.title
        font.pixelSize: heading.compact ? Skin.text.panelTitle : Skin.text.pageTitle
        font.weight: Skin.text.strong
        fontSizeMode: heading.multiline ? Text.Fit : Text.HorizontalFit
        minimumPixelSize: heading.multiline ? Skin.text.caption : Skin.text.label
        wrapMode: heading.multiline ? Text.WordWrap : Text.NoWrap
        maximumLineCount: heading.multiline ? 2 : 1
        // С многоточием Qt обрезает длинное слово до подбора размера шрифта.
        // В две строки сначала вписываем название, сохраняя место для действий.
        elide: heading.multiline ? Text.ElideNone : Text.ElideRight
        clip: heading.multiline
        ToolTip.visible: hover.hovered && (truncated || contentWidth > width || contentHeight > height)
        ToolTip.delay: Skin.motion.hint
        ToolTip.text: Format.tooltip(heading.title)
        HoverHandler { id: hover }
    }
}
