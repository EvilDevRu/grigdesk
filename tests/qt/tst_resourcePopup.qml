pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/shell" as Shell
import "../../client/ui/state" as State
import "../../client/ui/theme"

Item {
    id: screen

    width: 900
    height: 480

    // Чтение локальных файлов через XMLHttpRequest в qmltestrunner отключено,
    // поэтому подписи повторяют нужные ключи qt.json. Настоящие каталоги
    // проходят проверку в сценарии qt_smoke resources.
    readonly property var catalogs: ({
        ru: {
            resources: "Ресурсы",
            loading: "Загрузка",
            resourceUnavailable: "Нет свежих данных",
            resourceStale: "Последний снимок в {time}",
            resourceMinute: "Последняя минута",
            demo: "Демо",
            close: "Закрыть",
            resourceProcessor: "Процессор",
            resourceMemory: "Память",
            resourceThread: "{count} поток",
            resourceThreadsFew: "{count} потока",
            resourceThreads: "{count} потоков",
            resourceTemperature: "{value} °C",
            resourceSize: "{value} ГБ",
            resourceUsed: "{used} из {total} ГБ",
            resourceAvailable: "Доступно памяти",
            resourceSwap: "Подкачка",
            resourceSwapOff: "Отключена",
            resourceDisks: "Диски",
            resourceFreeSpace: "Свободно",
            resourceDataDisk: "· GrigDesk",
            resourceMoreDisk: "Ещё {count} диск",
            resourceMoreDisksFew: "Ещё {count} диска",
            resourceMoreDisks: "Ещё {count} дисков",
            resourceCollapseDisks: "Свернуть",
            resourceHiddenDiskFull: "Среди скрытых разделов есть почти заполненный",
            resourceDiskTipUsed: "Занято {used} из {total} ГБ",
            resourceDiskTipPercent: "Заполнено на {percent}",
            resourceFree: "Свободно {size}"
        },
        en: {
            resources: "Resources",
            loading: "Loading",
            resourceUnavailable: "No current data",
            resourceStale: "Last reading at {time}",
            resourceMinute: "Last minute",
            demo: "Demo",
            close: "Close",
            resourceProcessor: "Processor",
            resourceMemory: "Memory",
            resourceThread: "{count} thread",
            resourceThreadsFew: "{count} threads",
            resourceThreads: "{count} threads",
            resourceTemperature: "{value} °C",
            resourceSize: "{value} GB",
            resourceUsed: "{used} of {total} GB",
            resourceAvailable: "Available memory",
            resourceSwap: "Swap",
            resourceSwapOff: "Disabled",
            resourceDisks: "Disks",
            resourceFreeSpace: "Free",
            resourceDataDisk: "· GrigDesk",
            resourceMoreDisk: "{count} more disk",
            resourceMoreDisksFew: "{count} more disks",
            resourceMoreDisks: "{count} more disks",
            resourceCollapseDisks: "Show less",
            resourceHiddenDiskFull: "A hidden partition is nearly full",
            resourceDiskTipUsed: "{used} of {total} GB used",
            resourceDiskTipPercent: "{percent} full",
            resourceFree: "{size} free"
        }
    })

    Item {
        id: trigger
        objectName: "trigger"
        width: Skin.sizes.resourceButton
        height: Skin.sizes.button
        anchors.top: parent.top
        anchors.right: parent.right
    }

    QtObject {
        id: channel

        property int count: 0
        signal received(var page)

        function fetch(request) {
            count++
        }

        function reset() {
        }
    }

    State.ResourceMonitor {
        id: monitor
        reader: channel
        port: 8100
        watching: false
    }

    Shell.ResourcePopup {
        id: popup
        trigger: trigger
        anchorX: screen.width / 2
        monitor: monitor
        labels: screen.catalogs[popup.language]
        language: "ru"
    }

    TestCase {
        name: "ResourcePopup"
        when: windowShown

        function init() {
            failOnWarning(/.*/)
            screen.width = 900
            screen.height = 480
            tryCompare(screen.Window.window, "height", 480)
            popup.language = "ru"
            popup.close()
            tryCompare(popup, "visible", false)
            compare(popup.expanded, false)
            monitor.port = 8100
            monitor.watching = false
            monitor.restart(true)
            compare(monitor.sample, null)
        }

        function cleanup() {
            popup.close()
            tryCompare(popup, "visible", false)
        }

        /**
         * Строк раздела несколько, поэтому собираем видимых потомков по имени,
         * а не первый найденный элемент.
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

        function disk(mount, free, extra) {
            return Object.assign({mountpoint: mount, freeGb: free}, extra || {})
        }

        function sample(disks, extra) {
            const rows = Object.assign({
                cpu: 24,
                ramPercent: 61,
                ramUsedGb: 19.5,
                ramTotalGb: 32,
                ramFreeGb: 12.5,
                swapUsedGb: 0.6,
                swapTotalGb: 8
            }, extra || {})
            rows.disks = disks
            monitor.receive({rows: rows}, Date.now())
            settle()
        }

        // Раскладка строк и сокращение текста выполняются при polish, поэтому
        // перед любым чтением геометрии или кликом по строке ждём его завершения
        // для всех элементов окна.
        function settle() {
            verify(waitForPolish(screen.Window.window))
        }

        function open() {
            popup.open()
            tryCompare(popup, "opened", true)
            settle()
        }

        function toggle() {
            return findChild(popup.contentItem, "resourceDisksToggle")
        }

        function five() {
            return [
                disk("/home", 15.2, {dataHome: true, totalGb: 429.5, usedGb: 414.3, percent: 96.5}),
                disk("/", 27.3, {totalGb: 97.9, usedGb: 70.6, percent: 72.1}),
                disk("/var/lib/docker", 99.3, {totalGb: 476.9, usedGb: 377.6, percent: 79.2}),
                disk("/data", 412.7),
                disk("/srv/backup", 780.5)
            ]
        }

        /**
         * Без разделов блок с заголовком и разделителем скрыт целиком:
         * пустая строка с прочерком не выдаёт отсутствие данных за диск.
         */
        function test_noDisks() {
            open()
            compare(popup.sample, null)
            verify(!findChild(popup.contentItem, "resourceDisks").visible)
            verify(!findChild(popup.contentItem, "resourceDisksSeparator").visible)
            verify(!toggle().visible)
            compare(named(popup.contentItem, "resourceDiskPath").length, 0)

            sample([])
            compare(popup.disks.length, 0)
            verify(!findChild(popup.contentItem, "resourceDisks").visible)
            verify(findChild(popup.contentItem, "resourceSwap").visible)
        }

        /**
         * Один и три раздела показываются полностью без кнопки раскрытия.
         * Подпись раздела данных видна только у раздела с отметкой dataHome.
         */
        function test_compactCounts() {
            sample([five()[0]])
            open()
            compare(popup.disks.length, 1)
            compare(named(popup.contentItem, "resourceDiskPath").length, 1)
            verify(!toggle().visible)
            compare(named(popup.contentItem, "resourceDiskData").length, 1)

            popup.close()
            sample(five().slice(0, 3))
            open()
            compare(popup.disks.length, 3)
            compare(named(popup.contentItem, "resourceDiskPath").length, 3)
            verify(!toggle().visible)
            compare(named(popup.contentItem, "resourceDiskData").length, 1)
            compare(collect(popup.contentItem, child => child.objectName === "resourceDiskData").length, 3)
        }

        /**
         * Пять разделов: сначала три приоритетные строки и «Ещё 2 диска»,
         * после нажатия — все пять и «Свернуть» со стрелкой вверх.
         */
        function test_expandCollapse() {
            sample(five())
            open()
            compare(named(popup.contentItem, "resourceDiskPath").length, 3)
            compare(findChild(popup.contentItem, "resourceDisk-0").mapToItem(popup.contentItem, 0, 0).x, 0)
            const button = toggle()
            verify(button.visible)
            compare(button.text, "Ещё 2 диска")
            compare(findChild(button, "resourceDisksArrow").rotation, 0)
            verify(!findChild(button, "resourceDisksAlarm").visible)

            mouseClick(button)
            settle()
            compare(popup.expanded, true)
            compare(named(popup.contentItem, "resourceDiskPath").length, 5)
            compare(button.text, "Свернуть")
            compare(findChild(button, "resourceDisksArrow").rotation, 180)

            mouseClick(button)
            settle()
            compare(popup.expanded, false)
            settle()
            compare(named(popup.contentItem, "resourceDiskPath").length, 3)
            compare(button.text, "Ещё 2 диска")
            const paths = collect(popup.contentItem, child => child.objectName === "resourceDiskPath")
                .map(child => child.text)
            compare(paths, ["/home", "/", "/var/lib/docker"])
        }

        /**
         * Очередной снимок не сворачивает список и не пересоздаёт строки, пока
         * значения разделов не изменились. Изменившийся объём обновляет строку.
         */
        function test_expansionSurvivesMetrics() {
            sample(five())
            open()
            mouseClick(toggle())
            settle()
            compare(popup.expanded, true)
            const first = findChild(popup.contentItem, "resourceDisk-0")
            const last = findChild(popup.contentItem, "resourceDisk-4")

            sample(five(), {cpu: 77, ramPercent: 63})
            wait(0)
            compare(popup.expanded, true)
            compare(named(popup.contentItem, "resourceDiskPath").length, 5)
            compare(findChild(popup.contentItem, "resourceDisk-0"), first)
            compare(findChild(popup.contentItem, "resourceDisk-4"), last)

            const changed = five()
            changed[4].freeGb = 980.4
            sample(changed)
            compare(findChild(popup.contentItem, "resourceDisk-4").disk.freeGb, 980.4)
            compare(popup.expanded, true)
            compare(named(popup.contentItem, "resourceDiskPath").length, 5)
            compare(named(popup.contentItem, "resourceDiskFree")[4].text, "980,4 ГБ")
        }

        /**
         * Закрытие панели возвращает список к трём строкам и фокус — кнопке.
         * Смена подключения сбрасывает раскрытие даже при открытом окне.
         */
        function test_resetOnCloseAndPort() {
            sample(five())
            open()
            mouseClick(toggle())
            settle()
            compare(popup.expanded, true)

            keyClick(Qt.Key_Escape)
            tryCompare(popup, "visible", false)
            compare(popup.expanded, false)
            verify(trigger.activeFocus)

            open()
            compare(named(popup.contentItem, "resourceDiskPath").length, 3)
            mouseClick(toggle())
            settle()
            compare(popup.expanded, true)
            monitor.port = 8101
            compare(popup.expanded, false)
            compare(popup.disks.length, 0)
            verify(!findChild(popup.contentItem, "resourceDisks").visible)

            sample(five())
            compare(named(popup.contentItem, "resourceDiskPath").length, 3)
            compare(toggle().text, "Ещё 2 диска")
        }

        /**
         * Границы 10 и 30 ГБ строгие и сравниваются до округления. Цвет получают
         * полоса и значение; неизвестное значение остаётся прочерком нейтрального цвета.
         */
        function test_toneThresholds() {
            compare(popup.diskTone(9.99), Skin.colors.warn)
            compare(popup.diskTone(10), Skin.colors.pending)
            compare(popup.diskTone(29.99), Skin.colors.pending)
            compare(popup.diskTone(30), Skin.colors.accent)
            compare(popup.diskTone(148), Skin.colors.accent)
            compare(popup.diskTone(undefined), Skin.colors.muted)

            sample([
                disk("/nine", 9.99),
                disk("/ten", 10),
                disk("/twentynine", 29.99, {percent: 99.6}),
                disk("/thirty", 30, {percent: 70}),
                disk("/zero", 0, {percent: 100}),
                disk("/unknown", undefined)
            ])
            open()
            mouseClick(toggle())
            settle()
            const values = named(popup.contentItem, "resourceDiskFree")
            const bars = named(popup.contentItem, "resourceDiskBar")
            const tones = [Skin.colors.warn, Skin.colors.pending, Skin.colors.pending,
                Skin.colors.accent, Skin.colors.warn, Skin.colors.muted]
            compare(values.length, 6)
            for (let i = 0; i < values.length; ++i) {
                compare(values[i].color, tones[i])
                compare(bars[i].fill, tones[i])
                verify(bars[i].mapToItem(popup.contentItem, 0, 0).y
                    > values[i].mapToItem(popup.contentItem, 0, values[i].height).y)
                const row = findChild(popup.contentItem, "resourceDisk-" + i)
                compare(row.mapToItem(popup.contentItem, 0, 0).x, 0)
            }
            compare(values.map(child => child.text), ["10 ГБ", "10 ГБ", "30 ГБ", "30 ГБ", "0 ГБ", "—"])
            fuzzyCompare(bars[2].value, 0.996, 1e-9)
            compare(bars[5].value, 0)
            compare(bars[2].height, Skin.space.tiny)
            compare(bars[2].mapToItem(popup.contentItem, bars[2].width, 0).x, popup.contentItem.width)
        }

        /**
         * Значок тревоги появляется у кнопки только когда почти заполненный
         * раздел скрыт за пределами первых трёх строк.
         */
        function test_hiddenAlarm() {
            sample([
                disk("/home", 15.2, {dataHome: true}),
                disk("/", 27.3),
                disk("/var/lib/docker", 99.3),
                disk("/backup", 5.7)
            ])
            open()
            verify(popup.hiddenAlarm)
            compare(toggle().text, "Ещё 1 диск")
            verify(findChild(toggle(), "resourceDisksAlarm").visible)

            mouseClick(toggle())
            settle()
            compare(popup.hiddenAlarm, false)
            verify(!findChild(toggle(), "resourceDisksAlarm").visible)

            popup.close()
            sample([
                disk("/home", 7.2, {dataHome: true}),
                disk("/", 27.3),
                disk("/var/lib/docker", 99.3),
                disk("/backup", 50)
            ])
            open()
            compare(popup.hiddenAlarm, false)
            verify(!findChild(toggle(), "resourceDisksAlarm").visible)
            compare(named(popup.contentItem, "resourceDiskFree")[0].color, Skin.colors.warn)
        }

        /**
         * Длинный путь сокращается многоточием и не наезжает на значение,
         * а подсказка называет полный путь и все известные объёмы.
         */
        function test_longPathAndAlignment() {
            const path = "/run/media/user/" + "very-long-segment/".repeat(8) + "mount"
            sample([
                disk(path, 27.3, {totalGb: 97.9, usedGb: 70.6, percent: 72.1}),
                disk("/", 148),
                disk("/home", 15.2, {dataHome: true, totalGb: 429.5})
            ])
            open()
            const paths = named(popup.contentItem, "resourceDiskPath")
            const values = named(popup.contentItem, "resourceDiskFree")
            compare(paths[0].text, path)
            // Раскладка текста ленивая: сокращение видно после первого кадра панели.
            tryCompare(paths[0], "truncated", true)
            compare(popup.diskTip(popup.disks[0]),
                path + "\nЗанято 70,6 из 97,9 ГБ · Свободно 27,3 ГБ · Заполнено на 72%")
            compare(popup.diskTip(popup.disks[1]), "/\nСвободно 148 ГБ")
            compare(popup.diskTip(popup.disks[2]), "/home\nСвободно 15,2 ГБ")

            const head = findChild(popup.contentItem, "resourceFreeSpace")
            const right = head.mapToItem(popup.contentItem, head.width, 0).x
            compare(right, popup.contentItem.width)
            for (let i = 0; i < paths.length; ++i) {
                // Ряд пути не наезжает на значение, а при нехватке места сокращается
                // ровно до отступа перед ним. Раскладка округляет ширину до целых пикселей.
                const row = paths[i].parent
                const gap = values[i].mapToItem(popup.contentItem, 0, 0).x
                    - row.mapToItem(popup.contentItem, row.width, 0).x
                verify(gap >= Skin.space.md - 1)
                if (paths[i].truncated) {
                    verify(gap <= Skin.space.md + 1)
                }
                verify(paths[i].mapToItem(popup.contentItem, paths[i].width, 0).x
                    <= row.mapToItem(popup.contentItem, row.width, 0).x + 1)
                compare(values[i].mapToItem(popup.contentItem, values[i].width, 0).x, right)
                compare(values[i].horizontalAlignment, Text.AlignRight)
            }
            const bars = named(popup.contentItem, "resourceDiskBar")
            for (const bar of bars) {
                compare(bar.mapToItem(popup.contentItem, 0, 0).x, 0)
                compare(bar.width, popup.contentItem.width)
            }

            // Подпись раздела данных идёт сразу после короткого пути.
            const badge = named(popup.contentItem, "resourceDiskData")[0]
            compare(badge.text, "· GrigDesk")
            compare(badge.color, Skin.colors.muted)
            verify(badge.font.pixelSize < paths[2].font.pixelSize)
            const follow = badge.mapToItem(popup.contentItem, 0, 0).x
                - paths[2].mapToItem(popup.contentItem, paths[2].width, 0).x
            verify(follow >= Skin.space.xs - 1 && follow <= Skin.space.xs + 1)
        }

        /**
         * Русские формы различают 1, 2–4 и 11–14; английская — только один диск.
         */
        function test_plural() {
            compare(popup.moreDisks(1), "Ещё 1 диск")
            compare(popup.moreDisks(2), "Ещё 2 диска")
            compare(popup.moreDisks(5), "Ещё 5 дисков")
            compare(popup.moreDisks(11), "Ещё 11 дисков")
            compare(popup.moreDisks(21), "Ещё 21 диск")
            compare(popup.threads(16), "16 потоков")

            sample(five())
            open()
            popup.language = "en"
            compare(toggle().text, "2 more disks")
            compare(findChild(popup.contentItem, "resourceFreeSpace").text, "Free")
            compare(collect(popup.contentItem, child => child.text === "Disks").length, 1)
            compare(collect(popup.contentItem, child => child.text === "Диски").length, 0)
            mouseClick(toggle())
            settle()
            compare(toggle().text, "Show less")
            compare(popup.diskTip(popup.disks[0]), "/home\n414.3 of 429.5 GB used · 15.2 GB free · 97% full")
            compare(named(popup.contentItem, "resourceDiskFree").map(child => child.text),
                ["15.2 GB", "27.3 GB", "99.3 GB", "412.7 GB", "780.5 GB"])
        }

        /**
         * В низком окне панель ограничена доступной высотой, содержимое
         * прокручивается под закреплённой шапкой, а кнопка остаётся доступной.
         */
        function test_scrollLimit() {
            sample(five())
            screen.height = 300
            tryCompare(screen.Window.window, "height", 300)
            open()
            const view = findChild(popup.contentItem, "resourceScroll")
            const close = findChild(popup.contentItem, "closeResources")
            const heading = findChild(popup.contentItem, "resourcePeriod")
            const headingTop = heading.mapToItem(popup.contentItem, 0, 0).y
            verify(popup.height < popup.naturalHeight)
            verify(popup.y + popup.height * popup.scale <= screen.height - Skin.space.md * popup.scale)
            verify(view.contentHeight > view.height)
            const closeBottom = close.mapToItem(popup.contentItem, 0, close.height).y
            verify(closeBottom <= view.mapToItem(popup.contentItem, 0, 0).y)

            view.contentY = view.contentHeight - view.height
            const button = toggle()
            const bottom = button.mapToItem(view, 0, button.height).y
            verify(bottom > 0 && bottom <= view.height)
            verify(button.mapToItem(view, 0, 0).y >= 0)

            mouseClick(toggle())
            settle()
            compare(popup.expanded, true)
            compare(named(popup.contentItem, "resourceDiskPath").length, 5)
            verify(view.contentHeight > view.height)
            view.contentY = view.contentHeight - view.height
            verify(button.mapToItem(view, 0, button.height).y <= view.height)
            const last = findChild(popup.contentItem, "resourceDisk-4")
            const lastBottom = last.mapToItem(view, 0, 0).y + last.height + Skin.space.xs
            compare(lastBottom, button.mapToItem(view, 0, 0).y)
            compare(heading.mapToItem(popup.contentItem, 0, 0).y, headingTop)

            mouseClick(button)
            settle()
            compare(popup.expanded, false)
            view.contentY = view.contentHeight - view.height
            const first = findChild(popup.contentItem, "resourceDisk-0")
            verify(first.mapToItem(view, 0, 0).y >= 0)
            verify(first.mapToItem(view, 0, first.height).y <= view.height)
            compare(heading.mapToItem(popup.contentItem, 0, 0).y, headingTop)
        }
    }
}
