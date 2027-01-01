import QtQuick

QtObject {
    required property int step

    readonly property int hairline: 1
    readonly property int micro: 2
    readonly property int tiny: 3
    readonly property int xs: 4
    readonly property int sm: 6
    readonly property int md: 8
    readonly property int lg: 12
    readonly property int xl: 16
    readonly property int xxl: 20
    readonly property int section: 24
    readonly property int gutter: 32

    readonly property int pageInset: xl
    readonly property int headerGap: md + step * micro
    readonly property int tool: sm - hairline
    readonly property int compact: md - hairline
    readonly property int inlineGap: md + hairline
    readonly property int row: md + micro
    readonly property int itemInset: lg - hairline
    readonly property int panel: lg + micro
    readonly property int settingsInset: panel + step * micro
    readonly property int sidebar: xl - hairline
    readonly property int sheet: xxl + micro
    readonly property int message: inlineGap + step * micro
    readonly property int thread: section + step * sm
}
