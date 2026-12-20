import QtQuick
import "../theme"

Glyph {
    required property string provider
    property string providerColor: ""

    readonly property var mark: ProviderMarks.items.find(item => item.id === provider.toLowerCase())
    readonly property color tone: Skin.options.validAccent(providerColor)
        ? providerColor : mark?.color || Skin.colors.muted

    size: Skin.sizes.avatarSmall
    // Уменьшение втрое на программном рендерере теряет тонкие линии узла Codex.
    rasterSize: Math.max(size * 2, Math.round(size * Screen.devicePixelRatio * Skin.zoom))
    ink: Skin.colors.readable(tone)
    pathData: mark?.path || Symbols.paths.chat
    viewBox: mark?.box || "0 0 24 24"
    strokeWidth: mark ? mark.stroke || 0 : Skin.sizes.stroke
}
