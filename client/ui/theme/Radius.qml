import QtQuick

QtObject {
    required property int preset
    readonly property real factor: [0, 0.3, 0.55, 1][preset]
    readonly property int xs: Math.round(4 * factor)
    readonly property int sm: Math.round(6 * factor)
    readonly property int md: Math.round(9 * factor)
    readonly property int lg: Math.round(12 * factor)
    readonly property int xl: Math.round(17 * factor)

    readonly property int button: md
    readonly property int field: md
    readonly property int choice: Math.round(8 * factor)
    readonly property int menu: lg
    readonly property int menuItem: sm
    readonly property int card: Math.round(10 * factor)
    readonly property int notice: Math.round(11 * factor)
    readonly property int message: Math.round(15 * factor)
    readonly property int composer: xl
    readonly property int dialog: xl
    readonly property int badge: Math.round(7 * factor)
    readonly property int mark: Math.round(xs / 2)
    readonly property int underline: Math.round(xs / 4)

    function avatar(size: real): real {
        return Math.min(size / 2, size * factor / 3.6)
    }
}
