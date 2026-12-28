pragma ComponentBehavior: Bound

import QtQuick
import QtTest
import "../../client/ui/modules/chats"

Item {
    id: screen
    width: 410
    height: 520
    readonly property alias session: chat
    readonly property var labels: ({
        chatCommandSkill: "Навык",
        chatCommandUnavailable: "Только в терминале",
        chatCommandBusy: "Занят",
        chatCommandFiles: "Есть файлы",
        chatCommandMemory: "Нет памяти",
        chatCommandArguments: "Нужен аргумент",
        chatCompactArguments: "Лишний аргумент",
        chatNoCommands: "Нет команд",
        chatNoSkills: "Нет навыков"
    })
    readonly property var contextDialog: ({canChange: true})
    readonly property var catalog: ({ commands: {
        first: [
            {cmd: "/cost", run: "prompt", desc: "Стоимость"},
            {cmd: "/help", run: "none", desc: "Справка"},
            {cmd: "/plan", run: "prompt", userMessage: true, args: true, desc: "План"},
            {cmd: "/diff-review", run: "prompt", kind: "skill", desc: "Ревью изменений"}
        ],
        second: [{cmd: "$Review", run: "prompt", desc: "Ревью"}]
    } })
    property var sent: null

    QtObject {
        id: chat
        property var selected: ({})
        property bool working: false
        property var displayModel: ({provider: "first"})
    }

    Item {
        width: screen.width
        y: screen.height - height
        height: 70

        TextInput {
            id: input
            anchors.fill: parent
        }

        CommandMenu {
            id: menu
            desk: screen
            field: input
            hasFiles: false
            canPost: true
            onInsert: value => input.text = value
            onSubmit: (value, command, directive) => screen.sent = [value, command, directive]
        }
    }

    TestCase {
        name: "ChatCommands"
        when: windowShown

        function init() {
            failOnWarning(/.*/)
            chat.displayModel = {provider: "first"}
            chat.selected = {}
            chat.working = false
            menu.hasFiles = false
            screen.sent = null
            input.text = ""
            input.forceActiveFocus()
        }

        function test_navigation() {
            input.text = "/"
            tryCompare(menu, "visible", true)
            compare(menu.matches.map(row => row.name), ["/cost", "/help", "/plan", "/diff-review"])
            compare(menu.current, 0)
            menu.step(-1)
            compare(menu.current, 3)
            menu.step(1)
            compare(menu.current, 0)
            menu.step(1)
            compare(menu.current, 2)
            menu.send()
            compare(input.text, "/plan ")
            compare(menu.blocked, "Нужен аргумент")
            input.text += "задача"
            menu.send()
            compare(screen.sent, ["/plan задача", "", "/plan"])
        }

        function test_disabled() {
            input.text = "/help"
            compare(menu.current, -1)
            menu.send()
            compare(screen.sent, null)
            input.text = "/cost"
            chat.working = true
            compare(menu.blocked, "Занят")
            input.text = "/plan тест"
            compare(menu.blocked, "Занят")
            input.text = "/cost"
            chat.working = false
            menu.hasFiles = true
            compare(menu.blocked, "Есть файлы")
            menu.send()
            compare(screen.sent, null)
            input.text = "$DIFF-REVIEW проверь"
            menu.send()
            compare(screen.sent, ["/diff-review проверь", "", ""])
        }

        // Пока открыто меню, клавиша отправки относится к выделенной строке.
        // После Esc справочная команда в поле не запускает одноимённый префикс.
        function test_disabledExact() {
            chat.selected = {commandCatalog: {
                skills: [{cmd: "/helper", kind: "skill", run: "prompt", desc: "Помощник"}]
            }}
            input.text = "/help"
            tryCompare(menu, "visible", true)
            compare(menu.current, 1)
            compare(menu.blocked, "")
            verify(menu.handle({key: Qt.Key_Escape, modifiers: Qt.NoModifier}))
            tryCompare(menu, "visible", false)
            compare(menu.blocked, screen.labels.chatCommandUnavailable)
            menu.send()
            compare(screen.sent, null)
            compare(input.text, "/help")
        }

        // До запуска сессии навык приходит с моделями. Обе подсказки вставляют
        // родное имя, а готовый запрос с файлами отправляется обычным ходом.
        function test_native_skill() {
            for (const prefix of ["/diff", "$diff"]) {
                screen.sent = null
                input.text = prefix
                compare(menu.matches.length, 1)
                compare(menu.matches[0].name, prefix + "-review")
                menu.send()
                compare(input.text, "/diff-review ")
                compare(screen.sent, null)
                menu.hasFiles = true
                chat.working = true
                input.text += "проверь изменения"
                compare(menu.blocked, "")
                menu.send()
                compare(screen.sent, ["/diff-review проверь изменения", "", ""])
            }
        }

        // В сессии проектный список заменяет общие навыки сразу для обоих
        // префиксов, а одноимённая команда сохраняет приоритет.
        function test_session_skills() {
            chat.selected = {commandCatalog: {
                commands: [{cmd: "/status", run: "prompt", desc: "Статус"}],
                skills: [
                    {cmd: "/status", kind: "skill", run: "prompt", desc: "Совпадение"},
                    {cmd: "/local", kind: "skill", run: "prompt", desc: "Проект"}
                ]
            }}
            input.text = "/"
            compare(menu.matches.map(row => row.name), ["/cost", "/help", "/plan", "/status", "/local"])
            input.text = "$"
            compare(menu.matches.map(row => row.name), ["$local"])
            input.text = "/LOCAL проверь"
            menu.send()
            compare(screen.sent, ["/local проверь", "", ""])
            input.text = "/status"
            menu.send()
            compare(screen.sent, ["/status", "/status", ""])
        }

        function test_session() {
            input.text = "$"
            compare(menu.matches.length, 1)
            chat.selected = {commandCatalog: {commands: [], skills: []}}
            compare(menu.matches.length, 0)
            compare(menu.blocked, "Нет навыков")
            input.text = "/diff"
            compare(menu.matches.length, 0)
            chat.selected = {commandCatalog: {skills: null, commands: [
                {cmd: "/compact", desc: "Сжать", run: "prompt"}
            ]}}
            input.text = "/diff"
            compare(menu.matches.length, 1)
            input.text = "/compact только решения"
            compare(menu.blocked, "Лишний аргумент")
            chat.selected = {}
            chat.displayModel = {provider: "second"}
            input.text = "/"
            compare(menu.blocked, "Нет команд")
            input.text = "$rev"
            menu.send()
            compare(input.text, "$Review ")
            compare(screen.sent, null)
        }

        function test_plain_text() {
            for (const value of ["/tmp/file", "$HOME", "см. /cost", "/unknown проба", "текст $diff-review"]) {
                input.text = value
                compare(menu.visible, false)
                menu.send()
                compare(screen.sent, [value, "", ""])
            }
            input.text = "/COST full"
            menu.send()
            compare(screen.sent, ["/cost full", "/cost", ""])
        }
    }
}
