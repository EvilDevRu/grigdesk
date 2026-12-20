pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/shell" as Shell
import "../../client/ui/theme"

Item {
    id: screen

    width: 900
    height: 480

    QtObject {
        id: channel

        property var sent: []
        signal received(var page)

        function fetch(request) {
            sent = sent.concat([request])
        }

        function reset() {
            sent = []
        }
    }

    Shell.ProviderStrip {
        id: strip

        x: Skin.space.md
        width: screen.width - 360
        height: Skin.sizes.bar
        phone: false
        draggable: true
        desk: QtObject {
            readonly property string language: "en"
            readonly property bool compact: false
            readonly property var labels: new Proxy({}, {get: (values, key) => String(key)})
            readonly property var readers: ({usage: channel})
            readonly property var catalog: QtObject {
                property var providers: []
            }
        }
    }

    TestCase {
        name: "UsagePopup"
        when: windowShown

        function init() {
            strip.width = screen.width - 360
            strip.desk.catalog.providers = [
                {id: "alpha", name: "Alpha", color: ""},
                {id: "beta", name: "Beta", color: ""}
            ]
        }

        function cleanup() {
            strip.panel.close()
            tryCompare(strip.panel, "visible", false)
        }

        /**
         * Прокручиваемая область не должна перехватывать нажатие повтора.
         * После ошибки перечитываем сохранённые значения без нового замера.
         */
        function test_retryAndHide() {
            const trigger = findChild(strip, "providerLimits")
            tryCompare(trigger, "visible", true)
            mouseClick(trigger)
            tryCompare(strip.panel, "opened", true)
            compare(channel.sent.length, 1)
            channel.received({error: "offline"})

            const content = strip.panel.contentItem
            const retry = findChild(content, "usageRetry")
            tryCompare(retry, "visible", true)
            mouseClick(retry)
            compare(channel.sent.length, 2)
            compare(channel.sent[1].kind, "list")

            channel.received({rows: {alpha: {state: "unsupported"}}})
            const first = findChild(content, "usageRefresh-alpha")
            verify(!first.visible)
            const second = findChild(content, "usageRefresh-beta")
            tryVerify(() => second.mapToItem(content, 0, second.height).y <= content.height)
            mouseClick(second)
            compare(channel.sent.length, 3)
            compare(channel.sent[2].providerId, "beta")

            const reading = {
                state: "ok",
                measuredAt: Date.now(),
                lines: [{amount: 0, currency: "USD"}]
            }
            channel.received({rows: {beta: reading}})
            compare(second.symbol, "check")

            // Повторная доставка кэша не подтверждает нового замера.
            mouseClick(second)
            channel.received({rows: {beta: reading}})
            compare(second.symbol, "refresh")
            strip.desk.catalog.providers = []
            tryCompare(trigger, "visible", false)
            tryCompare(strip.panel, "visible", false)
            compare(channel.sent.length, 0)
        }

        /**
         * Кнопка фокуса должна оставаться видимой в длинном списке.
         * Переход по Tab не запускает замер и не уводит фокус к открытому чату.
         */
        function test_keyboard() {
            strip.desk.catalog.providers = Array.from({length: 12}, (_, i) => ({
                id: "p" + i,
                name: "Agent " + i,
                color: ""
            }))
            const trigger = findChild(strip, "providerLimits")
            tryCompare(trigger, "visible", true)
            mouseClick(trigger)
            tryCompare(strip.panel, "opened", true)
            channel.received({rows: {}})

            const content = strip.panel.contentItem
            const list = findChild(content, "usageList")
            tryVerify(() => list.contentHeight > list.height)
            for (let i = 0; i < 12; ++i) {
                keyClick(Qt.Key_Tab)
                const button = findChild(content, "usageRefresh-p" + i)
                tryCompare(button, "activeFocus", true)
                const top = button.mapToItem(list, 0, 0).y
                verify(top >= 0 && top + button.height <= list.height)
            }
            compare(channel.sent.length, 1)
        }

        /**
         * Геометрия кнопки меняется даже без изменения ширины самого окна.
         * При повторном открытии панель должна следовать текущей позиции кнопки.
         */
        function test_anchor() {
            const trigger = findChild(strip, "providerLimits")
            for (const width of [250, 400, 200]) {
                strip.width = width
                waitForPolish(trigger)
                mouseClick(trigger)
                tryCompare(strip.panel, "opened", true)
                const x = trigger.mapToItem(strip.panel.parent, 0, 0).x
                const limit = screen.width - strip.panel.width - strip.panel.edge
                fuzzyCompare(strip.panel.x, Math.min(x, limit), 1)
                keyClick(Qt.Key_Escape)
                tryCompare(strip.panel, "visible", false)
            }
        }
    }
}
