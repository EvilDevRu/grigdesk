pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtTest
import "../../client/ui/shell" as Shell
import "../../client/ui/theme"

Item {
    id: screen

    width: 1000
    height: 510

    QtObject {
        id: channel
        signal received(var page)
    }

    Shell.Navigation {
        id: nav

        unread: 0
        sections: []
        desk: QtObject {
            property bool focusMode: false
            readonly property bool localMode: true
            readonly property QtObject taskRuns: QtObject {
                property var counts: null
            }
            readonly property int logicalWidth: screen.width / Skin.zoom
            readonly property var labels: new Proxy({}, {get: (values, key) => String(key)})
            readonly property var readers: ({navigation: channel})
            readonly property var appearance: ({
                leftOrder: [],
                leftHidden: [],
                rightOrder: [],
                rightHidden: []
            })
        }
    }

    Shell.SideRail {
        id: rail

        height: screen.height / scale - y / scale
        scale: Skin.zoom
        transformOrigin: Item.TopLeft
        rightSide: false
        label: "Разделы"
        nav: nav
        selected: menu.visible ? "tools" : nav.section
        onPick: (entry, trigger) => menu.show(entry.id, trigger)
    }

    Shell.SectionMenu {
        id: menu
        nav: nav
        railWidth: rail.width
    }

    TestCase {
        name: "SectionMenu"
        when: windowShown

        /**
         * Возвращаем фокус окну, чтобы каждый способ вызова проверялся
         * независимо от оставшейся в фокусе кнопки предыдущего теста.
         */
        function init() {
            failOnWarning(/.*/)
            screen.forceActiveFocus()
            rail.y = 70
            nav.section = "chats"
            nav.plugins = ["video", "telegram", "github", "showcase"].map(id => ({
                id,
                group: "tools",
                system: true
            }))
        }

        // Кнопки сохраняют порядок и положение между сменами масштаба.
        // Состояние очереди и временные разделы из теста убираем целиком.
        function cleanup() {
            menu.close()
            tryCompare(menu, "visible", false)
            Skin.zoom = 1
            nav.sections = []
            nav.desk.taskRuns.counts = null
        }

        // Отметка меняется и при загрузке раздела, и при выходе из него.
        // Обновление числа не должно подменять сам раздел и его кнопку.
        function test_pipelineCount() {
            nav.sections = [{id: "pipeline"}]
            nav.section = "pipeline"
            const current = nav.current
            const button = findChild(rail, "rail-pipeline")
            verify(!!button)
            nav.desk.taskRuns.counts = {running: 8}
            verify(nav.current === current)
            verify(findChild(rail, "rail-pipeline") === button)
            verify(button.description.endsWith(" · 8"))
            nav.desk.taskRuns.counts = null
            verify(!button.description.endsWith(" · 8"))
        }

        /**
         * Кнопка находится в прокручиваемой рейке. Открываем список мышью
         * только после раскладки, чтобы проверить настоящие координаты.
         */
        function openMenu() {
            const trigger = findChild(rail, "rail-tools")

            waitForPolish(trigger)
            mouseClick(trigger)
            tryCompare(menu, "opened", true)
            tryCompare(findChild(menu.contentItem, "sectionList"), "height", menu.availableHeight)

            return trigger
        }

        /**
         * При открытии мышью рамка первого пункта не должна изображать выбор.
         * Активный раздел виден сразу, в том числе при повторном открытии.
         */
        function test_compact() {
            const trigger = openMenu()

            compare(menu.width, 184)
            compare(menu.height, 156)

            for (const name of ["menuSearch", "refreshSections", "closeSections"]) {
                verify(!findChild(menu.contentItem, name)?.visible, name)
            }

            const first = findChild(menu.contentItem, "entry-video")

            compare(first.height, 36)
            compare(first.background.border.width, 0)

            const list = findChild(menu.contentItem, "sectionList")

            tryVerify(() => !!list.itemAtIndex(1))
            mouseClick(list.itemAtIndex(1))
            tryCompare(menu, "visible", false)
            compare(nav.section, "telegram")

            openMenu()
            tryVerify(() => list.itemAtIndex(1)?.background.selected)
            compare(list.itemAtIndex(1).background.border.width, 0)
            mouseClick(trigger)
            tryCompare(menu, "visible", false)
            tryCompare(trigger, "activeFocus", true)
        }

        /**
         * При вызове с клавиатуры начинаем с активного пункта и даём
         * выбрать соседний, не переводя фокус в скрытое поле поиска.
         */
        function test_keyboardOpen() {
            nav.section = "telegram"

            const trigger = findChild(rail, "rail-tools")

            waitForPolish(trigger)
            trigger.forceActiveFocus(Qt.TabFocusReason)
            verify(trigger.visualFocus)
            keyClick(Qt.Key_Space)
            tryCompare(menu, "opened", true)
            compare(menu.trigger, trigger)

            const list = findChild(menu.contentItem, "sectionList")

            compare(list.currentIndex, 1)
            keyClick(Qt.Key_Down)
            keyClick(Qt.Key_Return)
            tryCompare(menu, "visible", false)
            compare(nav.section, "github")

            keyClick(Qt.Key_Space)
            tryCompare(menu, "opened", true)
            compare(list.currentIndex, 2)
        }

        /**
         * Координаты рейки масштабируются вместе с содержимым окна.
         * У нижней границы весь список должен оставаться доступным.
         */
        function test_position() {
            Skin.zoom = 1.5

            const trigger = openMenu()
            const first = findChild(menu.contentItem, "entry-video")
            const center = trigger.mapToItem(screen, 0, trigger.height / 2)

            fuzzyCompare(first.mapToItem(screen, 0, first.height / 2).y, center.y, 1)
            fuzzyCompare(menu.x, rail.width * Skin.zoom, 1)
            keyClick(Qt.Key_Escape)
            tryCompare(menu, "visible", false)
            tryCompare(trigger, "activeFocus", true)

            rail.y = screen.height - 48 * Skin.zoom
            openMenu()
            verify(menu.y + menu.height * menu.scale <= screen.height)
            mouseClick(screen, screen.width - 10, 10)
            tryCompare(menu, "visible", false)
            compare(nav.section, "chats")
        }

        /**
         * В старом профиле терминал мог стоять первым. Закрепление сохраняет
         * порядок остальных инструментов и возможность скрыть кнопку.
         */
        function test_terminalOrder() {
            nav.plugins = ["shelf", "terminal", "docker"].map(id => ({
                id,
                group: "dock",
                system: true
            }))
            const settings = {
                rightOrder: ["terminal", "docker", "shelf"],
                rightHidden: []
            }
            const ids = includeHidden => nav.arrange("right", settings, includeHidden).map(item => item.id)

            compare(ids(false), ["docker", "shelf", "terminal"])
            settings.rightHidden = ["terminal"]
            compare(ids(false), ["docker", "shelf"])
            compare(ids(true), ["docker", "shelf", "terminal"])
        }

        /**
         * Каталог может прислать длинную подпись и измениться, пока меню
         * открыто. Пустая группа должна убрать меню вместе с кнопкой.
         */
        function test_catalog() {
            const title = "Очень длинное название инструмента <тест>"

            nav.plugins = [{
                id: "extra",
                label: title,
                group: "tools"
            }]
            openMenu()
            compare(menu.height, 48)

            const row = findChild(menu.contentItem, "entry-extra") as AbstractButton

            compare(row.Accessible.name, title)
            mouseMove(row)
            tryVerify(() => row.ToolTip.visible)
            compare(row.ToolTip.text, title.replace("<", "&lt;"))

            nav.plugins = nav.plugins.concat({id: "video", group: "tools"})
            tryCompare(menu, "height", 84)
            nav.plugins = []
            tryCompare(menu, "visible", false)
        }

        /**
         * Группа tools приходит из каталога. При нехватке высоты стрелки
         * должны прокручивать её и открывать строку за пределами первого экрана.
         */
        function test_keyboard() {
            nav.plugins = Array.from({length: 20}, (_, i) => ({
                id: "tool-" + i,
                group: "tools"
            }))
            openMenu()

            const list = findChild(menu.contentItem, "sectionList")

            compare(list.count, 20)
            verify(list.height < list.contentHeight)
            keyClick(Qt.Key_Up)
            tryCompare(list, "currentIndex", 19)
            tryVerify(() => list.contentY > 0)
            keyClick(Qt.Key_Return)
            tryCompare(menu, "visible", false)
            compare(nav.section, "tool-19")
            openMenu()
            tryVerify(() => list.contentY > 0)
            tryVerify(() => list.itemAtIndex(19)?.background.selected)
        }
    }
}
