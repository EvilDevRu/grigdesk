pragma ComponentBehavior: Bound
import QtCore
import QtTest
import "../../client/ui/modules/settings" as SettingsUI

TestCase {
    name: "Profile"

    SettingsUI.Profile {
        id: profile
        storage.location: "file://" + StandardPaths.writableLocation(StandardPaths.AppConfigLocation)
            + "/profile-test.ini"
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
        compare(saved.language, row.saved.language)
        compare(saved.theme, 1)
        compare(saved.systemFrame, true)

        profile.restore(row.fallback, false)
        compare(profile.prefs.language, "ru")
        compare(profile.prefs.theme, 1)
        compare(profile.prefs.systemFrame, true)
    }
}
