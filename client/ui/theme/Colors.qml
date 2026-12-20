import QtQuick

QtObject {
    required property int theme
    required property int tint
    required property string customAccent
    required property var hints
    readonly property bool light: theme === 1
        || (theme === 2 && hints.colorScheme === Qt.ColorScheme.Light)
    readonly property bool oled: theme === 3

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
    readonly property var avatars: ["#ef91b2", "#80b9fc", "#f5b477", "#71d0c0", "#afa6ff"]
    readonly property color picked: customAccent || accents[tint] || accents[0]
    readonly property color accent: customAccent ? readable(picked) : picked
    readonly property color active: Qt.alpha(accent, light ? 0.1 : 0.13)
    readonly property color bubble: Qt.alpha(accent, light ? 0.11 : 0.16)
    readonly property color accentInk: light ? "#ffffff" : "#111323"
    readonly property color ok: light ? "#087761" : "#72d3c3"
    readonly property color warn: light ? "#b73446" : "#ff928a"
    readonly property color pending: accents[3]
    readonly property color closeHover: "#c42b3a"
    readonly property color closeInk: "#ffffff"
    readonly property color modalShade: "#99050912"
    readonly property color menuShade: "#44050912"
    readonly property color editorLine: Qt.alpha(accent, 0.32)
    readonly property color editorFocus: Qt.alpha(accent, 0.68)

    /**
     * Переводим каналы sRGB в линейное пространство перед расчётом яркости.
     * Цвета здесь непрозрачные, пользователь задаёт только шесть цифр RGB.
     */
    function luminance(value: color): real {
        const channel = v => v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
        return 0.2126 * channel(value.r) + 0.7152 * channel(value.g) + 0.0722 * channel(value.b)
    }

    /**
     * Проверяем акцент и как текст на подложке, и как фон основной кнопки.
     * Меняем только отображаемый цвет, в профиле остаётся оригинал.
     */
    function readable(value: color): color {
        const background = luminance(hover)
        const foreground = luminance(accentInk)
        const surface = light ? Math.min(background, foreground) : Math.max(background, foreground)
        const target = light ? "#000000" : "#ffffff"
        let candidate = value
        for (let step = 1; step <= 20; ++step) {
            const level = luminance(candidate)
            const ratio = light ? (surface + 0.05) / (level + 0.05) : (level + 0.05) / (surface + 0.05)
            if (ratio >= 4.5) {
                break
            }
            candidate = Qt.tint(value, Qt.alpha(target, step / 20))
        }
        return candidate
    }
}
