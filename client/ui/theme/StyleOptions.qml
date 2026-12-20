import QtQuick

QtObject {
    readonly property var defaults: ({
        theme: 0,
        tint: 0,
        customAccent: "",
        density: 1,
        scale: 100,
        rounding: 2,
        motion: 2,
        typeface: "",
        weight: 0
    })
    readonly property var themes: ["dark", "light", "followSystem", "oled"]
    readonly property var densities: ["tight", "normal", "relaxed"]
    readonly property var corners: ["squareCorners", "subtleCorners", "regularCorners", "roundCorners"]
    readonly property var speeds: ["noMotion", "quickMotion", "normal"]
    readonly property var weights: ["normal", "mediumWeight", "boldWeight"]
    readonly property var tints: ["lavender", "blue", "green", "accentAmber", "accentPink"]
    readonly property var scales: [80, 90, 100, 110, 125, 135, 150]
    readonly property var families: [""].concat(Array.from(Qt.fontFamilies()))

    readonly property var choices: ({
        theme: themes,
        density: densities,
        rounding: corners,
        motion: speeds,
        tint: tints,
        weight: weights
    })

    /**
     * В профиле хранятся индексы вариантов, имя шрифта и процент масштаба.
     * Экран настроек и витрина показывают одни и те же подписанные значения.
     */
    function items(key, labels) {
        if (key === "scale") {
            return scales.map(n => ({
                id: String(n),
                label: n + "%"
            }))
        }
        if (key === "typeface") {
            return families.map(name => ({
                id: name,
                label: name || labels.defaults
            }))
        }
        return choices[key].map((name, i) => ({
            id: String(i),
            label: labels[name]
        }))
    }

    function validAccent(value) {
        return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)
    }

    /**
     * Схема общая для загруженного профиля и подтверждения изменений.
     * Плохое значение одного поля не сбрасывает остальные настройки.
     */
    function normalize(settings) {
        for (const [key, values] of Object.entries(choices)) {
            const index = settings[key]
            if (!Number.isInteger(index) || index < 0 || index >= values.length) {
                settings[key] = defaults[key]
            }
        }
        if (!scales.includes(settings.scale)) {
            settings.scale = defaults.scale
        }
        if (!families.includes(settings.typeface)) {
            settings.typeface = defaults.typeface
        }
        if (!validAccent(settings.customAccent)) {
            settings.customAccent = defaults.customAccent
        }
    }
}
