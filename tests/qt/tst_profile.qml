pragma ComponentBehavior: Bound
import QtCore
import QtTest
import "../../client/ui/services" as Services
import "../../client/ui/theme"

TestCase {
    name: "Profile"

    Services.Profile {
        id: profile
        storage.location: "file://" + StandardPaths.writableLocation(StandardPaths.AppConfigLocation)
            + "/profile-test.ini"
    }

    // Проверяем все платформы в том числе при прогоне Qt только на Linux.
    function test_windowChromePlatforms() {
        for (const platform of ["linux", "windows", "osx"]) {
            verify(Skin.supportsWindowChrome(platform), platform)
        }
        verify(!Skin.supportsWindowChrome("android"))
        compare(Skin.desktopWindowChrome, Skin.supportsWindowChrome(Qt.platform.os))
    }

    // Тихий период использует местные часы. Утром после ночного интервала
    // уведомления возвращаются сразу, без дополнительного часа ожидания.
    function test_quietHours() {
        const night = {quiet: true, quietFrom: 23, quietTo: 8}
        verify(!profile.quietAt(night, 22))
        verify(profile.quietAt(night, 23))
        verify(profile.quietAt(night, 0))
        verify(profile.quietAt(night, 7))
        verify(!profile.quietAt(night, 8))
        const meeting = {quiet: true, quietFrom: 9, quietTo: 11}
        verify(!profile.quietAt(meeting, 8))
        verify(profile.quietAt(meeting, 9))
        verify(!profile.quietAt(meeting, 11))
        verify(profile.quietAt({quiet: true, quietFrom: 9, quietTo: 9}, 13))
        verify(!profile.quietAt({quiet: false, quietFrom: 9, quietTo: 9}, 13))
    }

    // Частично повреждённый профиль не должен включать автосохранение
    // или отключать сочетание клавиш. Независимые поля остаются в силе.
    function test_deviceValues() {
        profile.apply({
            quietFrom: -1,
            quietTo: 24,
            notifications: "true",
            editorSize: 99,
            editorIndent: "16",
            editorBlur: 1,
            keySave: 8,
            keySettings: 1,
            editorWrap: true,
            leftHidden: ["editor", null, 2]
        }, false)
        for (const key of ["quietFrom", "quietTo", "notifications", "editorSize",
                "editorIndent", "editorBlur", "keySave"]) {
            compare(profile.prefs[key], profile.defaults[key], key)
        }
        compare(profile.prefs.keySettings, 1)
        verify(profile.prefs.editorWrap)
        compare(profile.prefs.leftHidden, ["editor"])
    }

    function test_launchLanguage_data() {
        return [
            {
                tag: "saved",
                saved: {language: "ru"},
                fallback: "en"
            },
            {
                tag: "unset",
                saved: {},
                fallback: "ru"
            }
        ]
    }

    /**
     * Язык запуска остаётся активным после сохранения темы и рамки окна.
     * Следующий запуск использует сохранённый язык или выбор системы.
     */
    function test_launchLanguage(row) {
        failOnWarning(/.*/)
        const initial = JSON.stringify(row.saved)
        profile.storage.setValue("preferences", initial)
        profile.storage.preferences = initial
        profile.restore("en", true)
        compare(profile.prefs.language, "en")
        compare(profile.prefs.systemFrame, false)

        profile.apply(profile.prefs, true)
        profile.apply(Object.assign({}, profile.prefs, {systemFrame: true}), true)
        profile.apply(Object.assign({}, profile.prefs, {theme: 1}), true)
        compare(profile.prefs.language, "en")

        // Qt записывает изменённые свойства с задержкой. Читаем результат
        // из хранилища после обновления, чтобы проверить сразу оба параметра.
        tryVerify(() => profile.storage.value("preferences") !== initial)
        const saved = JSON.parse(profile.storage.value("preferences"))
        compare(saved.language, row.saved.language ?? profile.defaults.language)
        compare(saved.theme, 1)
        compare(saved.systemFrame, true)

        profile.restore(row.fallback, false)
        compare(profile.prefs.language, "ru")
        compare(profile.prefs.theme, 1)
        compare(profile.prefs.systemFrame, true)
    }

    /**
     * При обновлении профиля старые флаги остаются осмысленными.
     * Если один параметр повреждён, остальные сохраняют свои значения.
     */
    function test_styleMigration() {
        failOnWarning(/.*/)
        profile.apply({light: true, density: true, scale: 125}, false)
        compare(profile.prefs.theme, 1)
        compare(profile.prefs.density, 0)
        compare(profile.prefs.scale, 125)
        compare(profile.prefs.rounding, 2)
        compare(profile.prefs.typeface, "")
        profile.apply({
            theme: -1,
            scale: 999,
            tint: 1.5,
            customAccent: "#bad",
            typeface: "_missing_font_",
            weight: null,
            rounding: "2",
            motion: 0,
            density: 2
        }, false)
        for (const key of ["theme", "scale", "tint", "customAccent", "weight", "typeface", "rounding"]) {
            compare(profile.prefs[key], profile.defaults[key], key)
        }
        compare(profile.prefs.motion, 0)
        compare(profile.prefs.density, 2)
    }
}
