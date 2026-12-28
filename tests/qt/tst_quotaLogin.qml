pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/modules/settings" as Settings

Item {
    id: screen
    width: 720
    height: 480

    property string message: ""
    property bool saving: false
    readonly property bool busy: actions.busy || saving
    readonly property var labels: new Proxy({}, {get: (_, key) => String(key)})
    readonly property var desk: ({
        port: 1,
        readers: {settingsAction: channel}
    })
    readonly property Settings.SettingsActions actions: Settings.SettingsActions {
        pane: screen
    }

    QtObject {
        id: channel
        property var sent: []
        property string copied: ""
        signal received(var reply)

        function fetch(request) {
            sent = sent.concat([request])
        }

        function copy(text) {
            copied = text
        }
    }

    Settings.QuotaLogin {
        id: login
        pane: screen
    }

    TestCase {
        name: "QuotaLogin"
        when: windowShown

        function init() {
            channel.sent = []
            channel.copied = ""
        }

        function cleanup() {
            screen.saving = false
            login.close()
            tryCompare(login, "visible", false)
        }

        // Запускаем вход и получаем ссылку без браузера. Все тесты проверяют
        // повторный запрос с тем же идентификатором попытки.
        function opening(link) {
            login.start("qwen", "QwenCloud")
            tryCompare(login, "opened", true)
            compare(channel.sent[0].action, "start")
            channel.received({info: {
                url: link,
                attemptId: "test",
                retryMs: 250
            }})
        }

        // Сохранение формы задерживает опрос до очередного интервала.
        // После освобождения тот же диалог продолжает опрос.
        function test_busyPoll() {
            opening("https://account.qwencloud.com/synthetic")
            screen.saving = true
            wait(310)
            compare(channel.sent.length, 1)
            screen.saving = false
            tryVerify(() => channel.sent.length === 2, 900)
            compare(channel.sent[1].action, "poll")
            channel.received({info: {retryMs: 250}})
        }

        // Открытый запрос опроса задерживает только отмену на сервере.
        // Кнопка сразу закрывает диалог, ответ опроса не возобновляет вход.
        function test_busyCancel() {
            opening("https://account.qwencloud.com/synthetic")
            tryVerify(() => channel.sent.length === 2, 900)
            compare(channel.sent[1].action, "poll")
            const cancel = findChild(login.contentItem, "settingsDialogCancel")
            verify(cancel.enabled)
            mouseClick(cancel)
            tryCompare(login, "visible", false)
            compare(channel.sent.length, 2)
            channel.received({info: {retryMs: 250}})
            tryVerify(() => channel.sent.length === 3, 900)
            compare(channel.sent[2].action, "cancel")
            compare(channel.sent[2].target, "test")
            channel.received({info: {}})
        }

        /**
         * Само открытие не запускает браузер. Срок следующей проверки
         * приходит от сервера, после отказа нельзя отправлять подтверждение.
         */
        function test_denied() {
            failOnWarning(/.*/)
            const link = "https://account.qwencloud.com/synthetic"
            opening(link)
            compare(channel.copied, "")
            const copy = findChild(login.contentItem, "quotaLoginCopy")
            tryVerify(() => copy.visible && copy.enabled && copy.width > 0)
            waitForRendering(copy)
            mouseClick(copy)
            compare(channel.copied, link)
            tryVerify(() => channel.sent.length === 2)
            compare(channel.sent[1].action, "poll")
            compare(channel.sent[1].target, "test")

            channel.received({info: {retryMs: 250}})
            tryVerify(() => channel.sent.length === 3)
            channel.received({error: "prefQuotaDenied"})
            compare(login.link, "")
            compare(login.verb, "")
            compare(screen.actions.error, "prefQuotaDenied")
            login.dismiss()
            compare(channel.sent[3].action, "cancel")
            channel.received({info: {}})
            tryCompare(login, "visible", false)
            compare(login.attempt, "")
            compare(channel.sent.length, 4)
        }
    }
}
