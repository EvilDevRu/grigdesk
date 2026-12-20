import QtQuick
import QtCore
import "../../theme"

QtObject {
    id: profile
    property var widths: ({})
    readonly property var defaults: Object.assign({}, Skin.options.defaults, {
        language: "ru",
        systemFrame: false,
        measure: 780,
        modelsInList: false,
        leftOrder: [],
        rightOrder: [],
        leftHidden: [],
        rightHidden: [],
        rail: true,
        preview: true,
        size: 15,
        time: true,
        markdown: true,
        preferred: "",
        ctrl: Qt.platform.os === "android"
    })
    property var prefs: defaults
    property string overrideLanguage: ""

    property Settings storage: Settings {
        id: store
        category: "client"
        property string preferences: ""
        property string sizes: ""
    }

    /**
     * Повреждённые настройки отдельной панели не мешают загрузке профиля.
     * Язык командной строки действует до завершения приложения.
     */
    function restore(language, forceLanguage) {
        const saved = decode(store.preferences)
        widths = decode(store.sizes)
        overrideLanguage = forceLanguage ? language : ""
        if (!forceLanguage && !["ru", "en"].includes(saved.language)) {
            saved.language = language
        }
        apply(saved, false)
    }

    /**
     * Каждый ключ хранит отдельный объект. Отбрасываем повреждённое значение
     * при чтении, оставляя исходный профиль до явного сохранения.
     */
    function decode(text) {
        try {
            const value = JSON.parse(text || "{}")
            return value && typeof value === "object" && !Array.isArray(value) ? value : {}
        } catch (error) {
            return {}
        }
    }

    /**
     * При движении мыши меняем ширину только в памяти. В постоянный профиль
     * пишем её при отпускании разделителя, отдельно для каждого инструмента.
     */
    function resizePane(key, value, save) {
        const next = Object.assign({}, widths)
        next[key] = value
        widths = next
        if (save) {
            store.sizes = JSON.stringify(next)
            store.sync()
        }
    }

    /**
     * Все панели получают один снимок настроек после подтверждения.
     * При заданном языке запуска сохраняем прежний выбор языка, если он был.
     */
    function apply(value, save) {
        const merged = Object.assign({}, defaults, value)
        if (typeof value.density === "boolean") {
            merged.density = value.density ? 0 : 1
        }
        if (value.light && value.theme === undefined) {
            merged.theme = 1
        }
        Skin.options.normalize(merged)
        merged.systemFrame = value.systemFrame === true
        delete merged.light

        if (save) {
            if (overrideLanguage) {
                merged.language = decode(store.preferences).language
            }
            store.preferences = JSON.stringify(merged)
            store.sync()
        }
        prefs = overrideLanguage ? Object.assign({}, merged, {language: overrideLanguage}) : merged
    }
}
