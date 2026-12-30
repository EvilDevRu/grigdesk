import QtQuick
import QtCore
import "../theme"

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
        preferredMode: "",
        preferredEffort: "",
        preferredSpeed: "",
        restoreSection: false,
        editorSize: 0,
        editorFont: "",
        editorIndent: "auto",
        editorNumbers: true,
        editorWrap: false,
        editorHighlight: true,
        editorTrim: false,
        editorBlur: false,
        notifications: false,
        notifyAnswer: true,
        notifyRequest: true,
        notifyDecision: true,
        notifySound: false,
        quiet: false,
        quietFrom: 23,
        quietTo: 8,
        keyNew: 0,
        keySettings: 0,
        keyFocus: 0,
        keySave: 0,
        keyFile: 0,
        keyProject: 0,
        ctrl: Qt.platform.os === "android"
    })
    property var prefs: defaults
    property string overrideLanguage: ""
    property alias lastSection: store.lastSection
    property alias gitTree: store.gitTree
    property alias pipelineTree: store.pipelineTree
    property alias resetDetails: store.resetDetails
    property alias composerExpanded: store.composerExpanded

    property Settings storage: Settings {
        id: store
        category: "client"
        property string preferences: ""
        property string sizes: ""
        property string lastSection: ""
        property bool gitTree: false
        property bool pipelineTree: false
        property bool resetDetails: false
        property bool composerExpanded: false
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

    // Для интервала через полночь достаточно попасть в одну из половин.
    // Равные границы означают весь день, час окончания в интервал не входит.
    function quietAt(value, hour) {
        if (!value.quiet) {
            return false
        }
        const start = value.quietFrom
        const end = value.quietTo
        return start < end ? hour >= start && hour < end : hour >= start || hour < end
    }

    /**
     * Ограничиваем сохранённые значения вариантами интерфейса. Названия
     * моделей проверяются при создании чата по каталогу выбранной машины.
     */
    function normalize(value) {
        for (const [key, fallback] of Object.entries(defaults)) {
            const entry = value[key]
            if (Array.isArray(fallback)) {
                value[key] = Array.isArray(entry) ? entry.filter(v => typeof v === "string") : []
            } else if (typeof entry !== typeof fallback) {
                value[key] = fallback
            }
        }
        for (const [key, variants] of Object.entries(Commands.alternatives)) {
            if (!Number.isInteger(value[key]) || !variants[value[key]]) {
                value[key] = 0
            }
        }
        for (const hour of ["quietFrom", "quietTo"]) {
            if (!Number.isInteger(value[hour]) || value[hour] < 0 || value[hour] > 23) {
                value[hour] = defaults[hour]
            }
        }
        if (!["auto", "2", "4", "tab"].includes(value.editorIndent)) {
            value.editorIndent = defaults.editorIndent
        }
        if (!Skin.options.families.includes(value.editorFont)) {
            value.editorFont = ""
        }
        if (!Number.isInteger(value.editorSize) || value.editorSize < 11 || value.editorSize > 24) {
            value.editorSize = 0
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
        normalize(merged)
        Skin.options.normalize(merged)
        merged.systemFrame = value.systemFrame === true
        delete merged.light

        if (save) {
            if (overrideLanguage) {
                merged.language = decode(store.preferences).language ?? defaults.language
            }
            store.preferences = JSON.stringify(merged)
            store.sync()
        }
        prefs = overrideLanguage ? Object.assign({}, merged, {language: overrideLanguage}) : merged
    }
}
