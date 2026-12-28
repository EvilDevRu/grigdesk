import QtQuick

QtObject {
    required property string typeface
    required property int weight
    readonly property string family: typeface || (Qt.platform.os === "android" ? "Roboto" : "Noto Sans")
    readonly property string mono: "monospace"
    readonly property int regular: [Font.Normal, Font.Medium, Font.DemiBold][weight]
    readonly property int medium: Math.max(Font.Medium, regular)
    readonly property int strong: weight ? Font.Bold : Font.DemiBold
    readonly property int bold: Font.Bold
    // Активную вкладку выделяют цвет и линия. Смена начертания сдвигала
    // соседние подписи и могла заменить весь ряд выпадающим списком.
    readonly property int tab: medium

    readonly property int overline: 10
    readonly property int meta: 11
    readonly property int caption: 12
    readonly property int body: 13
    readonly property int label: 14
    readonly property int brand: 15
    readonly property int compactTitle: 16
    readonly property int title: 17
    readonly property int panelTitle: 18
    readonly property int pageTitle: 20
    readonly property int dialogTitle: 21
    readonly property int resourceValue: 24
    readonly property real initialsRatio: 0.43
    readonly property real tracking: 0.75
    readonly property real reading: 1.24

    function startupTitle(width: real): int {
        return Math.max(pageTitle, Math.min(26, Math.floor(width / 14)))
    }
}
