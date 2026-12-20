pragma Singleton
import QtQuick

QtObject {
    property int theme: 0
    property int tint: 0
    property int density: 1
    property real zoom: 1
    readonly property bool touch: Qt.platform.os === "android"
    readonly property var hints: Qt.styleHints
    readonly property bool light: theme === 1
        || (theme === 2 && hints.colorScheme === Qt.ColorScheme.Light)
    readonly property bool oled: theme === 3
    readonly property int step: density - 1
    readonly property int heading: 60 + step * 6
    readonly property int button: touch ? 44 : 34 + step * 2
    readonly property int field: touch ? 44 : 36 + step * 4
    readonly property int row: 62 + step * 10

    readonly property color base: light ? "#ffffff" : oled ? "#000000" : "#111419"
    readonly property color side: light ? "#f5f6fa" : oled ? "#08080a" : "#171a21"
    readonly property color rail: light ? "#eef0f6" : oled ? "#000000" : "#0e1116"
    readonly property color panel: light ? "#f9faff" : oled ? "#101013" : "#1b1f27"
    readonly property color hover: light ? "#e6eaf2" : oled ? "#202026" : "#252a34"
    readonly property color line: light ? "#dce1ec" : oled ? "#29292d" : "#292f3b"
    readonly property color ink: light ? "#192133" : "#edf0f6"
    readonly property color soft: light ? "#47566f" : "#c4ccdc"
    readonly property color muted: light ? "#586782" : "#9aa6ba"
    readonly property var accents: light ? ["#5d49cd", "#1564b9", "#007667", "#965100", "#ac3574"]
        : ["#bbaaff", "#83bbff", "#63dec3", "#ffba76", "#f79fc2"]
    readonly property color accent: accents[tint] || accents[0]
    readonly property color active: Qt.alpha(accent, light ? 0.1 : 0.13)
    readonly property color bubble: Qt.alpha(accent, light ? 0.11 : 0.16)
    readonly property color onAccent: light ? "#ffffff" : "#111323"
    readonly property color ok: light ? "#087761" : "#72d3c3"
    readonly property color warn: light ? "#b73446" : "#ff928a"
}
