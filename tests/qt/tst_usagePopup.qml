pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/modules/settings" as Settings
import "../../client/ui/state" as State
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

    QtObject {
        id: liveChannel

        property var sent: []
        signal received(var page)

        function fetch(request) {
            sent = sent.concat([request])
        }

        function reset() {
            sent = []
        }
    }

    QtObject {
        id: installation

        property var sent: []
        signal received(var page)

        function fetch(request) {
            sent = sent.concat([request])
        }

        function reset() {
            sent = []
        }
    }

    QtObject {
        id: forecast
        signal received(var page)
        property int calls: 0

        function fetch(request) {
            if (request.module === "resetForecast" && request.kind === "list") {
                calls++
            }
        }

        function reset() {
            calls = 0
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
            property string language: "en"
            readonly property QtObject profile: QtObject {
                property bool resetDetails: false
            }
            readonly property bool compact: false
            readonly property bool localMode: true
            readonly property Settings.AgentInstaller agentInstaller: Settings.AgentInstaller {
                reader: installation
                available: true
                dialogOpen: false
                labels: strip.desk.labels
            }
            readonly property State.ProviderUsage usageFeed: State.ProviderUsage {
                active: false
                reader: channel
                watcher: liveChannel
                resetReader: forecast
                hasCodex: strip.desk.catalog.providers.some(provider => provider.id === "codex")
            }
            readonly property var labels: new Proxy({
                usageTitle: "Лимиты исполнителей",
                resetDeadline: "Deadline · {time}",
                resetToday: "Today at {time}",
                resetCountdownDays: "{days}d {time}",
                providerUpdateAvailable: "Update · {providers}",
                providerUpdateAction: "Update {provider}"
            }, {
                get: (values, key) => values[key] || String(key)
            })
            readonly property var readers: ({usage: channel, usageWatch: liveChannel,
                resetForecast: forecast})
            readonly property var catalog: QtObject {
                property var providers: []
            }
        }
    }

    TestCase {
        name: "UsagePopup"
        when: windowShown

        /**
         * Возвращаем язык и размер окна для каждой проверки, чтобы узкая
         * раскладка не влияла на геометрию в остальных сценариях.
         */
        function init() {
            strip.desk.language = "en"
            screen.width = 900
            strip.width = screen.width - 360
            strip.desk.catalog.providers = [
                {id: "alpha", name: "Alpha", color: ""},
                {id: "beta", name: "Beta", color: ""}
            ]
            strip.desk.usageFeed.active = true
            liveChannel.received({sync: true})
        }

        /**
         * События сайта не меняют запас. Обновление личной квоты не должно
         * сворачивать прогноз, включая переход с нуля на неизвестный остаток.
         */
        function test_resetStock() {
            strip.desk.catalog.providers = [{id: "codex", name: "Codex", color: ""}]
            open()
            const content = strip.panel.contentItem
            const row = {state: "ok", availableResets: 0, lines: [{period: "week", remaining: 70}]}
            channel.received({rows: {codex: row}})
            tryCompare(forecast, "calls", 1)
            const summary = findChild(content, "resetSummary")
            const toggle = findChild(content, "resetToggle")
            compare(summary.count, 0)
            verify(!toggle.visible)
            forecast.received({rows: {
                resetAt: Date.now() - 60000,
                grantAt: Date.now() - 1000,
                forecast: {chance24h: 0, chance48h: null},
                combined: {chance24h: 25, chance48h: 51}
            }})
            verify(summary.recent)
            compare(summary.count, 0)
            tryVerify(() => toggle.visible && toggle.width > 0)
            waitForRendering(toggle)
            if (!summary.expanded) {
                mouseClick(toggle)
            }
            tryCompare(summary, "expanded", true)
            tryCompare(named(content, "resetChance")[0], "text", "0%")
            compare(named(content, "resetChance").map(c => c.text), ["0%", "—", "25%", "51%"])
            liveChannel.received({rows: {codex: {state: "ok", lines: row.lines}}})
            verify(summary.count === undefined)
            verify(summary.expanded)
            liveChannel.received({error: "offline"})
            verify(!summary.recent)
            verify(summary.report.stale)
            liveChannel.received({resetSync: true})
            const yesterday = strip.desk.usageFeed.now - 86400001
            forecast.received({rows: {resetAt: yesterday, forecast: {}}})
            verify(!summary.recent)
            compare(named(content, "resetChance").length, 2)
            strip.panel.close()
            tryCompare(strip.panel, "visible", false)
            const calls = forecast.calls
            open()
            compare(forecast.calls, calls)
            compare(channel.sent.length, 1)
            tryVerify(() => findChild(content, "resetSummary").expanded)
            const reopened = findChild(content, "resetToggle")
            tryVerify(() => reopened.visible && reopened.width > 0)
            waitForRendering(reopened)
            mouseClick(reopened)
            tryCompare(strip.desk.profile, "resetDetails", false)
            liveChannel.received({resetSync: true})
            forecast.received({rows: null})
            verify(!reopened.visible)
        }

        /**
         * Сигнал между открытием потока и снимком не должен потеряться.
         * При выключенном размещении поток не восстанавливает скрытый блок.
         */
        function test_resetStream() {
            strip.desk.catalog.providers = [{id: "codex", name: "Codex", color: ""}]
            open()
            const row = {state: "ok", availableResets: 2, lines: [{period: "week", remaining: 70}]}
            const packet = {resetReport: {forecast: {chance24h: 17}, resetAt: Date.now() - 5000}}
            channel.received({rows: {codex: row}})
            tryCompare(forecast, "calls", 1)
            const summary = findChild(strip.panel.contentItem, "resetSummary")
            liveChannel.received(packet)
            verify(!summary.report)
            forecast.received({rows: {forecast: {chance24h: 8}}})
            compare(summary.report.forecast.chance24h, 17)
            liveChannel.received({resetReport: {forecast: {chance24h: 30}}})
            compare(summary.report.forecast.chance24h, 30)
            compare(summary.count, 2)
            compare(forecast.calls, 1)
            liveChannel.received({resetSync: true})
            compare(forecast.calls, 2)
            liveChannel.received(packet)
            forecast.received({rows: null})
            liveChannel.received(packet)
            verify(!summary.report)
            compare(forecast.calls, 2)
            compare(channel.sent.length, 1)
            compare(summary.count, 2)
            liveChannel.received({resetSync: true})
            forecast.received({rows: packet.resetReport})
            verify(summary.recent)
            liveChannel.received({resetSync: true})
            liveChannel.received({end: true})
            verify(!strip.panel.feed.forecast.loading)
            forecast.received({rows: packet.resetReport})
            verify(summary.report.stale)
            liveChannel.received({sync: true})
            channel.received({rows: {codex: row}})
            const current = findChild(strip.panel.contentItem, "resetSummary")
            compare(current, summary)
            verify(strip.panel.feed.forecast.loading)
            forecast.received({error: "offline"})
            liveChannel.received(packet)
            verify(strip.panel.feed.forecast.loading)
            verify(current.report.stale)
            forecast.received({rows: packet.resetReport})
            verify(current.recent)
        }

        /**
         * Сверка, новый массив моделей и ручной замер не пересоздают строку.
         * При повторном открытии используем данные, пришедшие в закрытую панель.
         */
        function test_stableRefresh() {
            const feed = strip.desk.usageFeed
            const providers = Array.from({length: 10}, (_, i) => ({id: "p" + i, name: "P" + i, color: ""}))
            providers[0] = {id: "codex", name: "Codex", color: ""}
            strip.desk.catalog.providers = providers
            const row = {state: "ok", availableResets: 1, lines: [{period: "week", remaining: 70}]}
            const report = {resetAt: Date.now() - 10000, forecast: {chance24h: 12}}
            channel.received({rows: {codex: row}})
            forecast.received({rows: report})
            strip.desk.profile.resetDetails = true
            open()
            const content = strip.panel.contentItem
            const list = findChild(content, "usageList")
            const summary = findChild(content, "resetSummary")
            const button = findChild(content, "usageRefresh-codex")
            const provider = findChild(content, "usage-codex")
            tryVerify(() => summary.expanded && list.contentHeight > list.height)
            waitForRendering(summary)
            list.contentY = 18
            const height = list.contentHeight
            const status = provider.status
            const panelHeight = strip.panel.height
            liveChannel.received({sync: true})
            verify(feed.busy && !feed.loading)
            strip.desk.catalog.providers = providers.map(provider => Object.assign({}, provider))
            waitForRendering(summary)
            compare(findChild(content, "resetSummary"), summary)
            compare(list.contentY, 18)
            compare(list.contentHeight, height)
            compare(strip.panel.height, panelHeight)
            compare(button.opacity, 1)
            compare(button.contentItem.rotation, 0)
            verify(list.visible && summary.expanded)
            channel.received({error: "offline"})
            forecast.received({rows: report})
            verify(!feed.failed)
            compare(summary.count, 1)
            feed.refresh("codex")
            compare(provider.status, status)
            compare(button.opacity, 1)
            compare(button.rotation, 0)
            liveChannel.received({rows: {codex: row}})
            channel.received({rows: {codex: row}})
            waitForRendering(summary)
            compare(list.contentHeight, height)
            compare(list.contentY, 18)
            strip.panel.close()
            tryCompare(strip.panel, "visible", false)
            liveChannel.received({rows: {codex: Object.assign({}, row, {availableResets: 3})}})
            const calls = channel.sent.length
            const reads = forecast.calls
            open()
            compare(findChild(content, "resetSummary").count, 3)
            compare(channel.sent.length, calls)
            compare(forecast.calls, reads)
            compare(liveChannel.sent.length, 1)
            feed.active = false
            compare(feed.readings.size, 0)
            verify(!feed.forecast.report)
            feed.active = true
            liveChannel.received({sync: true})
            compare(forecast.calls, 1)
            verify(!feed.forecast.report)
        }

        /**
         * Общая блокировка кнопок не должна крутить соседнюю стрелку.
         * При повторе сразу после успеха галочка уступает место стрелке.
         */
        function test_refreshAnimation() {
            channel.received({rows: {}})
            open()
            const content = strip.panel.contentItem
            const button = findChild(content, "usageRefresh-alpha")
            const other = findChild(content, "usageRefresh-beta")

            waitForRendering(button)
            mouseClick(button)
            compare(strip.desk.usageFeed.checking, "alpha")
            tryVerify(() => button.contentItem.rotation > 0, Skin.motion.spin)
            compare(button.rotation, 0)
            compare(other.contentItem.rotation, 0)
            verify(!button.enabled && !other.enabled)

            strip.panel.close()
            tryCompare(strip.panel, "visible", false)
            compare(button.contentItem.rotation, 0)
            open()
            tryVerify(() => button.contentItem.rotation > 0, Skin.motion.spin)
            compare(channel.sent.length, 2)

            const reading = {
                state: "ok",
                measuredAt: Date.now(),
                lines: [{remaining: 65}]
            }
            channel.received({rows: {alpha: reading}})
            compare(button.contentItem.rotation, 0)
            compare(button.symbol, "check")

            mouseClick(button)
            compare(button.symbol, "refresh")
            tryVerify(() => button.contentItem.rotation > 0, Skin.motion.spin)
            channel.received({error: "offline"})
            compare(button.contentItem.rotation, 0)
            compare(button.symbol, "refresh")
        }

        /**
         * При отключённом движении активную проверку по-прежнему выделяет цвет.
         * Стрелка остаётся в исходном положении до получения ответа.
         */
        function test_refreshWithoutMotion() {
            Skin.appearance = Object.assign({}, Skin.options.defaults, {motion: 0})
            const reading = {
                state: "ok",
                lines: [{remaining: 65}]
            }
            channel.received({rows: {alpha: reading}})
            open()
            const button = findChild(strip.panel.contentItem, "usageRefresh-alpha")

            waitForRendering(button)
            compare(button.ink, Skin.colors.muted)
            mouseClick(button)
            compare(strip.desk.usageFeed.checking, "alpha")
            compare(button.ink, Skin.colors.accent)
            wait(100)
            compare(button.contentItem.rotation, 0)
            channel.received({rows: {alpha: reading}})
            compare(button.ink, Skin.colors.muted)
            verify(button.enabled)
        }

        /**
         * Срок анонса живёт отдельно от последнего сброса. Истечение срока
         * скрывает только отсчёт и оценку, не запрашивая новую статистику.
         */
        function test_deadline() {
            strip.desk.catalog.providers = [{id: "codex", name: "Codex", color: ""}]
            const feed = strip.desk.usageFeed
            feed.showing = false
            channel.received({rows: {}})
            const now = new Date(2026, 11, 31, 11, 51, 41).getTime()
            feed.now = now
            const report = {
                resetAt: now - 10000,
                deadlineAt: new Date(2026, 11, 31, 14, 59, 59, 999).getTime(),
                deadlineScore: 93,
                forecast: {}
            }
            forecast.received({rows: report})
            strip.desk.profile.resetDetails = false
            open()
            const content = strip.panel.contentItem
            const timer = findChild(content, "resetCountdown")
            const score = findChild(content, "resetScore")
            const label = findChild(content, "resetCountdownLabel")

            tryCompare(timer, "visible", true)
            compare(timer.text, "03:08:19")
            compare(label.text, "Deadline · Today at 15:00")
            compare(score.text, "93%")

            // Коррекция того же анонса приходит по подписке в открытую панель.
            // Полные сутки видны до перехода к последним 23 часам.
            const corrected = Object.assign({}, report, {deadlineAt: report.deadlineAt + 86400000})
            liveChannel.received({resetReport: corrected})
            compare(timer.text, "1d 03:08:19")
            compare(label.text, "Deadline · 01.01 15:00")
            compare(score.text, "93%")
            feed.now = corrected.deadlineAt - 86400000
            compare(timer.text, "1d 00:00:00")
            feed.now += 1000
            compare(timer.text, "23:59:59")
            feed.now = now

            const midnight = new Date(2026, 11, 31, 23, 59, 59, 999).getTime()
            liveChannel.received({resetReport: Object.assign({}, report, {deadlineAt: midnight})})
            compare(label.text, "Deadline · 01.01 00:00")
            compare(timer.text, "12:08:19")

            const observation = {
                observationOnly: true,
                deadlineAt: now + 36392000,
                deadlineScore: 83
            }

            liveChannel.received({resetReport: Object.assign({}, report, observation)})
            compare(label.text, "resetObservationEnd")
            compare(timer.text, "10:06:32")
            compare(score.text, "83%")
            strip.desk.profile.resetDetails = true
            verify(label.visible && timer.visible)
            feed.now = observation.deadlineAt
            verify(!label.visible && !timer.visible && !score.visible)
            feed.now = report.deadlineAt - 400
            liveChannel.received({resetReport: report})
            compare(label.text, "Deadline · Today at 15:00")
            compare(timer.text, "00:00:01")
            liveChannel.received({resetReport: Object.assign({}, report, {deadlineScore: null})})
            verify(!score.visible && timer.visible)
            feed.now = report.deadlineAt
            verify(!timer.visible)
            verify(findChild(content, "resetSummary").recent)
            compare(forecast.calls, 1)
            feed.showing = true
        }

        // Сбрасываем план установки и каналы запросов. Иначе
        // следующий сценарий мог бы открыть обновление прежней программы.
        function cleanup() {
            strip.desk.agentInstaller.reset()
            strip.desk.usageFeed.active = false
            strip.panel.close()
            tryCompare(strip.panel, "visible", false)
            Skin.zoom = 1
            Skin.appearance = Skin.options.defaults
        }

        /**
         * Строк в панели несколько, поэтому собираем потомков по условию,
         * а не первую найденную полосу.
         */
        function collect(item, accept) {
            const found = []

            for (const child of item.children) {
                if (accept(child)) {
                    found.push(child)
                }

                found.push(...collect(child, accept))
            }

            return found
        }

        function named(item, name) {
            return collect(item, child => child.objectName === name && child.visible)
        }

        function open() {
            mouseClick(findChild(strip, "providerLimits"))
            tryCompare(strip.panel, "opened", true)
        }

        /**
         * У значков рядом с именем меняется только цвет штриха.
         * Проверяем фон и после завершения анимации наведения.
         */
        function checkInlineHover(action) {
            action.hoverEnabled = true
            mouseMove(action, action.width / 2, action.height / 2)
            tryCompare(action, "hovered", true)
            wait(Skin.motion.feedback)
            compare(action.background.color.a, 0)
            compare(action.ink, Skin.colors.accent)
        }

        /**
         * Шестерёнка следует сразу за текстом и остаётся доступной при обрезке
         * длинного заголовка. При наведении приглушённый значок становится ярче.
         */
        function test_settingsButton() {
            open()

            const content = strip.panel.contentItem
            const title = collect(content, child => child.text === strip.desk.labels.usageTitle)[0]
            const settings = findChild(content, "usageSettings")
            const close = findChild(content, "usageClose")
            const gear = collect(settings, child => child.name === settings.symbol)[0]

            compare(settings.x, title.x + Math.ceil(title.implicitWidth))
            tryVerify(() => gear.ready)
            compare(gear.width, gear.height)
            mouseMove(close)
            tryCompare(settings, "opacity", 0.55)
            checkInlineHover(settings)
            compare(settings.opacity, 1)
            mouseMove(close)
            tryCompare(settings, "opacity", 0.55)

            screen.width = 320
            strip.width = screen.width - Skin.space.xl
            Skin.zoom = 1.5

            tryVerify(() => title.truncated)
            verify(settings.x + settings.width <= close.x)
            compare(settings.x, title.x + title.width)
        }

        /**
         * Скрытый исполнитель отмечается на счётчике и в собственной строке.
         * После установки исчезают обе точки без закрытия панели лимитов.
         */
        function test_providerUpdate() {
            const trigger = findChild(strip, "providerLimits")
            const initialWidth = trigger.width
            const providers = strip.desk.catalog.providers
            const updated = Object.assign({}, providers[1], {updateAvailable: true})
            strip.desk.catalog.providers = [providers[0], updated]
            compare(trigger.width, initialWidth)
            compare(named(strip, "providerUpdate-alpha").length, 0)
            compare(named(strip, "providerUpdate-beta").length, 1)
            verify(!findChild(strip, "providerUpgrade"))
            verify(trigger.description.includes("Update · Beta"))

            strip.width = strip.compactWidth
            compare(strip.shown, 1)
            compare(named(strip, "providerOverflowUpdate").length, 1)
            open()
            channel.received({rows: {}})
            const content = strip.panel.contentItem
            tryVerify(() => named(content, "usageUpdate-beta").length === 1)
            verify(!findChild(content, "usageUpgrade-beta").visible)
            compare(named(content, "usageUpdate-alpha").length, 0)

            strip.desk.catalog.providers = providers
            compare(named(strip, "providerOverflowUpdate").length, 0)
            compare(named(content, "usageUpdate-beta").length, 0)
            verify(!trigger.description.includes("Update"))
            compare(channel.sent.length, 1)
        }

        /**
         * Даже при двух обновлениях выбор определяется строкой. Появление
         * стрелки не сдвигает колонки, нажатие не запускает замер квоты.
         */
        function test_inlineUpdate() {
            const trigger = findChild(strip, "providerLimits")
            const initialWidth = trigger.width
            const update = {
                version: "2.0",
                latest: "2.1",
                installation: {canUpdate: true, lifecycleProtocol: 2},
                updateAvailable: true
            }

            open()
            channel.received({rows: {beta: {state: "unsupported"}}})

            const content = strip.panel.contentItem
            const width = strip.panel.width
            const first = strip.panel.first
            const providers = strip.desk.catalog.providers

            strip.desk.catalog.providers = providers.map(provider => Object.assign({}, provider, update))

            const action = findChild(content, "usageUpgrade-beta")
            const title = findChild(content, "usageName-beta")

            tryCompare(action, "visible", true)
            verify(findChild(content, "usageUpgrade-alpha").visible)
            verify(!findChild(content, "usageUpdate-beta").visible)
            verify(!findChild(content, "usageRefresh-beta").visible)
            verify(!findChild(strip, "providerUpgrade"))
            compare(trigger.width, initialWidth)
            compare(strip.panel.width, width)
            compare(strip.panel.first, first)
            compare(title.width, Math.ceil(title.implicitWidth))
            compare(action.x, title.x + title.width)
            verify(Math.abs(action.y + action.height / 2 - title.y - title.height / 2) <= 0.5)
            verify(action.iconSize < Skin.sizes.iconSmall)
            compare(action.ink, Skin.colors.muted)
            verify(action.description.includes("Beta"))
            verify(action.description.includes("2.0 → 2.1"))
            compare(installation.sent.length, 0)
            strip.width = strip.compactWidth
            verify(strip.panel.opened && action.enabled)
            waitForRendering(action)
            checkInlineHover(action)
            mouseClick(action)
            tryCompare(strip.panel, "visible", false)
            compare(installation.sent.length, 1)
            compare(installation.sent[0].action, "prepare")
            compare(installation.sent[0].target, "update")
            compare(installation.sent[0].id, "beta")
            compare(installation.sent[0].protocol, 2)
            compare(strip.desk.agentInstaller.agent.id, "beta")
            compare(channel.sent.length, 1)
        }

        function test_narrowUpdate_data() {
            return [
                {
                    tag: "regular",
                    title: "GPT (Codex)",
                    truncated: false
                },
                {
                    tag: "long",
                    title: "Alpha with a very long name",
                    truncated: true
                }
            ]
        }

        // Масштаб заставляет перенести время под имя. Кнопка остаётся
        // справа от текста и не перекрывает ни статус, ни замер квоты.
        function test_narrowUpdate(data) {
            screen.width = 320
            Skin.zoom = 1.5
            strip.width = screen.width - Skin.space.xl
            strip.desk.catalog.providers = [{
                id: "alpha",
                name: data.title,
                color: "",
                updateAvailable: true,
                installation: {canUpdate: true}
            }]

            open()
            channel.received({rows: {alpha: {
                state: "ok",
                measuredAt: Date.now(),
                lines: [{period: "week", remaining: 87}]
            }}})

            const content = strip.panel.contentItem
            const title = findChild(content, "usageName-alpha")
            const detail = findChild(content, "usageStatus-alpha")
            const action = findChild(content, "usageUpgrade-alpha")
            const refresh = findChild(content, "usageRefresh-alpha")

            tryCompare(strip.panel, "small", true)
            waitForRendering(action)
            tryVerify(() => title.truncated === data.truncated && title.width > 0)
            verify(action.visible && refresh.visible)
            compare(action.x, title.x + title.width)
            verify(action.x + action.width <= action.parent.width)
            verify(detail.y >= title.y + title.height)
            verify(detail.y >= action.y + action.height)
            verify(action.mapToItem(content, action.width, 0).x < refresh.mapToItem(content, 0, 0).x)
            verify(action.description.includes(title.text))
            mouseClick(action)
            tryCompare(strip.panel, "visible", false)
            compare(installation.sent.length, 1)
            compare(installation.sent[0].id, "alpha")
            compare(channel.sent.length, 1)
        }

        // При ошибке квот обновление выполняется из той же строки.
        // Повторять измерение для этого не нужно.
        function test_updateWithoutReadings() {
            const upgrade = {
                installation: {canUpdate: true},
                updateAvailable: true
            }

            strip.desk.catalog.providers = strip.desk.catalog.providers.map(
                provider => Object.assign({}, provider, upgrade))
            mouseClick(findChild(strip, "providerLimits"))
            tryCompare(strip.panel, "opened", true)

            const content = strip.panel.contentItem
            const action = findChild(content, "usageUpgrade-alpha")

            verify(action.visible)
            channel.received({error: "offline"})

            const retry = findChild(content, "usageRetry")

            tryCompare(retry, "visible", true)
            waitForRendering(action)
            verify(action.mapToItem(content, 0, 0).y >= retry.mapToItem(content, 0, retry.height).y)
            verify(!findChild(content, "usageRefresh-alpha").visible)
            mouseClick(action)
            tryCompare(strip.panel, "visible", false)
            compare(installation.sent[0].id, "alpha")
            compare(channel.sent.length, 1)
        }

        /**
         * Полоса показывает израсходованную долю (100 − остаток), а не остаток.
         * Пороги прежние: оранжевый от 90 % расхода, красный при ста процентах.
         * Все полосы начинаются и заканчиваются на одних и тех же границах,
         * заголовок стоит над левым краем полос, колонки «Осталось» больше нет.
         * Неизвестный остаток даёт прочерк вместо полной полосы.
         */
        function test_usedBars() {
            open()

            const now = Date.now()
            const resetsAt = now + 3 * 3600000

            channel.received({rows: {alpha: {
                state: "ok",
                measuredAt: now,
                lines: [
                    {
                        period: "fiveHours",
                        remaining: 2,
                        resetsAt
                    },
                    {
                        period: "week",
                        remaining: 96,
                        resetsAt
                    },
                    {
                        period: "week",
                        remaining: 46,
                        resetsAt
                    },
                    {
                        period: "month",
                        remaining: 62.3,
                        resetsAt
                    },
                    {
                        period: "month",
                        remaining: 10,
                        resetsAt
                    },
                    {
                        period: "month",
                        remaining: 0,
                        resetsAt
                    },
                    {
                        period: "week",
                        remaining: 100,
                        resetsAt
                    },
                    {
                        period: "week",
                        resetsAt
                    }
                ]
            }}})

            const content = strip.panel.contentItem

            tryVerify(() => named(content, "usageBar").length === 7)

            const expected = [
                [2, 0.98, Skin.colors.pending],
                [96, 0.04, Skin.colors.ok],
                [46, 0.54, Skin.colors.ok],
                [62.3, 0.377, Skin.colors.ok],
                [10, 0.9, Skin.colors.pending],
                [0, 1, Skin.colors.warn],
                [100, 0, Skin.colors.ok]
            ]
            const bars = named(content, "usageBar")
            const percentages = named(content, "usagePercent")

            compare(percentages.map(item => item.text), ["98%", "4%", "54%", "37.7%", "90%", "100%", "0%"])

            for (let i = 0; i < bars.length; ++i) {
                compare(bars[i].parent.entry.remaining, expected[i][0])
                fuzzyCompare(bars[i].value, expected[i][1], 1e-9)
                compare(bars[i].fill, expected[i][2])
                compare(bars[i].x, strip.panel.barStart - strip.panel.first)
                compare(bars[i].width, bars[0].width)
                verify(bars[i].x + bars[i].width < percentages[i].x)
                compare(percentages[i].x + percentages[i].width, strip.panel.barEnd - strip.panel.first)
                verify(!percentages[i].truncated)
                verify(bars[i].width > 0)
            }

            const headings = collect(content, child => child.text === "usageUsed")
            const origin = bars[0].mapToItem(content, 0, 0)

            compare(headings.length, 1)
            compare(collect(content, child => child.text === "usageLeft").length, 0)
            compare(headings[0].width, strip.panel.barEnd - strip.panel.barStart)
            compare(headings[0].mapToItem(content, 0, 0).x, origin.x)
            verify(headings[0].mapToItem(content, 0, 0).y < origin.y)

            const unknown = named(content, "usageUnknown")

            compare(unknown.length, 1)
            compare(unknown[0].text, "—")
            compare(unknown[0].mapToItem(content, 0, 0).x, origin.x)
            compare(named(unknown[0].parent, "usageCountdown").length, 1)
        }

        /**
         * Подпись баланса стоит на месте периода, а сумма начинается там же, где полосы.
         * Сумма выделена полужирным и красным при нуле. Полосы и прочерка
         * в колонке сброса у баланса нет.
         */
        function test_balanceLine() {
            open()

            channel.received({rows: {beta: {
                state: "ok",
                measuredAt: Date.now(),
                lines: [
                    {
                        amount: 0.44,
                        currency: "USD"
                    },
                    {
                        amount: 0,
                        currency: "EUR"
                    },
                    {
                        credits: "7 кредитов · 2 в резерве"
                    },
                    {
                        credits: "0 кредитов",
                        depleted: true
                    }
                ]
            }}})

            const content = strip.panel.contentItem

            tryVerify(() => named(content, "usageBalance").length === 4)

            const balances = named(content, "usageBalance")
            const amounts = named(content, "usageBalanceAmount")
            const period = collect(content, child => child.text === "usagePeriod")

            compare(period.length, 1)

            for (let i = 0; i < balances.length; ++i) {
                compare(balances[i].mapToItem(content, 0, 0).x, period[0].mapToItem(content, 0, 0).x)
                compare(balances[i].text, "usageBalance")
                compare(amounts[i].mapToItem(content, 0, 0).x, strip.panel.barStart)
                compare(amounts[i].font.weight, Skin.text.strong)
                compare(named(balances[i].parent, "usagePercent").length, 0)
                compare(named(balances[i].parent, "usageBar").length, 0)
                compare(named(balances[i].parent, "usageUnknown").length, 0)
                compare(named(balances[i].parent, "usageCountdown").length, 0)
            }

            compare(amounts[0].text, "0.44 $")
            compare(amounts[0].color, Skin.colors.ink)
            compare(amounts[1].text, "0.00 EUR")
            compare(amounts[1].color, Skin.colors.warn)
            compare(amounts[2].text, "7 кредитов · 2 в резерве")
            compare(amounts[2].color, Skin.colors.ink)
            compare(amounts[3].text, "0 кредитов")
            compare(amounts[3].color, Skin.colors.warn)
            verify(balances[0].height < Skin.sizes.row)
        }

        /**
         * В узком окне полосы сохраняют общие границы и положительную ширину,
         * заголовок и баланс остаются внутри панели.
         */
        function test_narrowBars() {
            screen.width = 330
            strip.width = screen.width - Skin.space.xl
            open()
            tryCompare(strip.panel, "small", true)

            channel.received({rows: {alpha: {
                state: "ok",
                measuredAt: Date.now(),
                lines: [
                    {
                        period: "fiveHours",
                        remaining: 2,
                        resetsAt: Date.now() + 600000
                    },
                    {
                        period: "week",
                        remaining: 46,
                        resetsAt: Date.now() + 600000
                    },
                    {
                        amount: 0.44,
                        currency: "USD"
                    }
                ]
            }}})

            const content = strip.panel.contentItem

            tryVerify(() => named(content, "usageBar").length === 2)

            const bars = named(content, "usageBar")
            const heading = collect(content, child => child.text === "usageUsed")[0]
            const balance = named(content, "usageBalance")[0]

            for (const bar of bars) {
                const percent = named(bar.parent, "usagePercent")[0]
                const countdown = named(bar.parent, "usageCountdown")[0]

                verify(bar.x + bar.width < percent.x)
                verify(percent.x + percent.width < countdown.x)
                compare(bar.x, bars[0].x)
                compare(bar.width, bars[0].width)
                verify(bar.width > 0)
            }

            const origin = bars[0].mapToItem(content, 0, 0)
            const money = balance.mapToItem(content, 0, 0)

            compare(heading.mapToItem(content, 0, 0).x, origin.x)
            verify(origin.x + bars[0].width <= content.width - strip.panel.inset)
            verify(origin.x + heading.width <= content.width)
            verify(money.x >= 0 && money.x + balance.width <= content.width - strip.panel.inset)
        }

        /**
         * При ширине окна в 320 пикселей и масштабе 150 % полоса уходит под число.
         * Сотые доли сохраняются и у границ диапазона, даже у старого замера.
         */
        function test_compactPercent() {
            screen.width = 320
            Skin.zoom = 1.5
            strip.width = screen.width - Skin.space.xl
            strip.desk.language = "ru"
            open()
            tryCompare(strip.panel, "tiny", true)

            channel.received({rows: {alpha: {
                state: "ok",
                stale: true,
                lines: [{remaining: 99.99}, {remaining: 0.01}]
            }}})

            const percentages = named(strip.panel.contentItem, "usagePercent")

            compare(percentages.map(item => item.text), ["0,01%", "99,99%"])

            for (const percent of percentages) {
                const bar = named(percent.parent, "usageBar")[0]
                const countdown = named(percent.parent, "usageCountdown")[0]

                compare(percent.color, Skin.colors.muted)
                verify(!percent.truncated)
                verify(bar.width > 0 && bar.y >= percent.y + percent.height)
                verify(percent.x >= bar.x && percent.x + percent.width < countdown.x)
            }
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
            compare(channel.sent.length, 4)
        }

        /**
         * Открытая панель подписывается на общий SSE-поток лимитов и принимает
         * новый снимок без повторного чтения кэша: строка оживает сама.
         */
        function test_liveStream() {
            const trigger = findChild(strip, "providerLimits")
            mouseClick(trigger)
            tryCompare(strip.panel, "opened", true)
            compare(liveChannel.sent.length, 1)
            compare(liveChannel.sent[0].module, "usage")
            compare(liveChannel.sent[0].kind, "watch")
            channel.received({rows: {alpha: {state: "unsupported"}}})

            const content = strip.panel.contentItem
            const first = findChild(content, "usageRefresh-alpha")
            verify(!first.visible)
            liveChannel.received({rows: {alpha: {
                state: "ok",
                measuredAt: Date.now(),
                lines: [{amount: 5, currency: "USD"}]
            }}})
            tryCompare(first, "visible", true)
            compare(channel.sent.length, 1)
        }

        /**
         * Кабинет может запросить повторный вход при наличии старого замера.
         * Причина остаётся видна до получения новой квоты по общему потоку.
         */
        function test_quotaSignIn() {
            strip.desk.catalog.providers = [{
                id: "qwen",
                name: "Qwen",
                color: "",
                quotaLogin: "QwenCloud"
            }]
            open()
            channel.received({rows: {qwen: {state: "unavailable"}}})

            const content = strip.panel.contentItem
            const row = findChild(content, "usage-qwen")
            const access = findChild(content, "usageAccess-qwen")
            const reading = {
                state: "auth_required",
                stale: true,
                measuredAt: Date.now() - 60000,
                lines: [{period: "month", remaining: 65}]
            }

            compare(row.status, strip.desk.labels.usageFailed)
            verify(access.visible)
            checkInlineHover(access)
            liveChannel.received({rows: {qwen: {state: "auth_required"}}})
            compare(row.status, strip.desk.labels.usageAuth)
            verify(row.missing)
            liveChannel.received({rows: {qwen: reading}})
            verify(row.stale && !row.missing)
            compare(row.status, strip.desk.labels.usageAuth + " · " + row.stamp(reading.measuredAt))

            liveChannel.received({rows: {qwen: {
                state: "ok",
                measuredAt: Date.now(),
                lines: reading.lines
            }}})
            verify(!row.stale && !row.status.includes(strip.desk.labels.usageAuth))
            verify(!access.visible)
            compare(channel.sent.length, 1)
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
