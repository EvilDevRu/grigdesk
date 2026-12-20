pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/state" as State
import "../../client/ui/shell" as Shell

Item {
    id: screen
    width: 800
    height: 480

    QtObject {
        id: channel
        property var last: null
        signal received(var page)
        function reset() {
            last = null
        }
        function fetch(request) {
            last = request
        }
    }
    State.AppEvents { id: bus }
    State.Catalog {
        id: directory
        reader: channel
    }
    State.WorkspaceContext {
        id: contextInfo
        catalog: directory
        project: ""
        repo: ""
        writing: false
        excerpts: () => []
    }
    Shell.Navigation {
        id: navigation
        unread: 0
        sections: [
            {id: "chats"},
            {id: "board", view: "board/BoardPage.qml"},
            {id: "sandboxes", view: "sandboxes/SandboxesPage.qml"}
        ]
        desk: QtObject {
            readonly property var labels: ({
                clear: "x", reload: "refresh", close: "close", searchRows: "search",
                detach: "detach", expandDock: "expand", panelBack: "back",
                noRows: "empty", copy: "copy", loading: "loading", project: "project",
                noMatch: "none", board: "board", sandboxes: "sandboxes"
            })
            readonly property var appearance: ({
                leftOrder: [], rightOrder: [], leftHidden: [], rightHidden: []
            })
            readonly property var readers: ({section: channel, navigation: menuChannel})
            readonly property var catalog: directory
            readonly property int logicalWidth: screen.width
            readonly property bool localMode: false
            readonly property bool focusMode: false
        }
    }
    QtObject {
        id: menuChannel
        signal received(var page)
    }
    Shell.SectionHost {
        id: panel
        anchors.fill: parent
        dock: false
        nav: navigation
        events: bus
        context: contextInfo
    }
    TestCase {
        name: "SectionHost"
        when: windowShown

        /**
         * Ответ приходит после создания представления. Сначала возвращаемся
         * к длинному списку, затем проверяем укороченную выдачу и новый порт.
         */
        function test_return() {
            failOnWarning(/.*/)
            const rows = Array.from({length: 80}, (_, i) => ({title: "task " + i, statusLabel: "ok"}))
            navigation.section = "board"
            compare(channel.last.module, "board")
            channel.received({rows})
            const list = findChild(panel, "section-list")
            tryCompare(list, "count", 80)
            findChild(panel, "section-search").text = "task"
            tryVerify(() => list.contentHeight > list.height + 600)
            list.contentY = list.originY + 520
            tryCompare(list, "contentY", list.originY + 520)
            navigation.section = "sandboxes"
            compare(channel.last.module, "sandboxes")
            compare(findChild(panel, "section-search").text, "")
            navigation.section = "board"
            compare(channel.last.module, "board")
            compare(findChild(panel, "section-search").text, "task")
            channel.received({rows})
            const next = findChild(panel, "section-list")
            tryVerify(() => Math.abs(next.contentY - next.originY - 520) < 1)
            navigation.home()
            compare(channel.last, null)
            navigation.section = "board"
            channel.received({rows: rows.slice(0, 1)})
            const shortList = findChild(panel, "section-list")
            tryCompare(shortList, "count", 1)
            tryCompare(shortList, "contentY", shortList.originY)
            navigation.home()
            bus.connectionChanged()
            navigation.section = "board"
            compare(findChild(panel, "section-search").text, "")
            navigation.home()
        }
    }
}
