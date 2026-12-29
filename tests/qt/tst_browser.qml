pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/modules/browser" as Browser

TestCase {
    id: screen
    name: "BrowserSession"
    readonly property var chat: ({
        tabId: "chat-tab",
        kind: "chat",
        key: "chosen",
        grantEpoch: 5,
        pageEpoch: 2,
        paused: true,
        busy: false
    })
    readonly property var task: ({
        tabId: "task-tab",
        kind: "task",
        key: "35",
        grantEpoch: 1,
        pageEpoch: 1,
        paused: false,
        busy: false
    })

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

    Browser.BrowserSession {
        id: session
        reader: channel
        chatId: "chosen"
        port: 0
        watching: false
        running: false
    }

    function init() {
        failOnWarning(/.*/)
        session.watching = false
        session.running = false
        session.port = 0
        session.reset()
        compare(channel.last, null)
        session.port = 8100
    }

    function list() {
        channel.received({tabs: [task, chat]})
    }

    function frame() {
        channel.received({tab: chat, frameId: "one", data: "aGVsbG8="})
    }

    /**
     * В фоне получаем только метаданные. Просмотр выбирает текущий разговор
     * и стирает последний кадр сразу после закрытия панели.
     */
    function test_watch() {
        session.running = true
        compare(channel.last.kind, "status")
        list()
        compare(session.chatTab.tabId, "chat-tab")
        compare(session.pending, "")
        session.watching = true
        list()
        compare(channel.last.kind, "frame")
        compare(channel.last.tabId, "chat-tab")
        frame()
        verify(session.image.startsWith("data:image/jpeg;base64,"))
        verify(session.canInput)
        session.watching = false
        compare(session.image, "")
        verify(!session.canInput)
    }

    /**
     * Старый кадр не выдаёт права на соседнюю задачу. Переключение порта
     * очищает очередь, список вкладок и изображение.
     */
    function test_lateFrame() {
        session.watching = true
        list()
        session.choose(task.tabId)
        frame()
        compare(session.selected, task.tabId)
        compare(session.image, "")
        verify(!session.canInput)
        session.refresh()
        list()
        compare(channel.last.tabId, task.tabId)
        session.port = 0
        frame()
        verify(!session.listed)
        compare(session.selected, "")
        compare(session.tabs.length, 0)
        compare(session.image, "")
        compare(channel.last, null)
    }

    /**
     * Закрытие страницы в другом окне не переносит право ввода на другую
     * задачу. Даже повторный опрос ждёт выбора человеком.
     */
    function test_closedSelection() {
        session.watching = true
        list()
        frame()
        session.refresh()
        channel.received({tabs: [task]})
        compare(session.selected, "")
        verify(session.selectionLost)
        verify(!session.canInput)
        compare(session.image, "")
        session.refresh()
        list()
        compare(session.selected, "")
        session.choose(task.tabId)
        verify(!session.selectionLost)
        compare(channel.last.tabId, task.tabId)
        compare(channel.last.kind, "frame")
    }

    /**
     * У старого сервера 404 на чтении списка означает отсутствие модуля.
     * Ручное обновление после смены версии восстанавливает панель.
     */
    function test_unsupported() {
        session.watching = true
        channel.received({error: "expired"})
        compare(session.failure, "browserUnsupported")
        verify(!session.listed)
        verify(!session.polling.running)
        session.refresh()
        list()
        frame()
        compare(session.failure, "")
        verify(session.polling.running)
    }

    /**
     * Успешный опрос не подтверждает результат открытия сайта и ввода.
     * Ручное обновление и новая команда снимают предыдущее сообщение.
     */
    function test_actionFailure() {
        session.watching = true
        list()
        frame()
        verify(session.send("prepare", {url: "not-an-address"}))
        channel.received({error: "invalid"})
        compare(session.failure, "browserPrepareFailed")
        session.refresh()
        list()
        frame()
        compare(session.failure, "browserPrepareFailed")
        verify(session.send("click", {x: 0.1, y: 0.3}))
        channel.received({error: "offline"})
        session.refresh()
        list()
        frame()
        compare(session.failure, "browserUnknown")
        session.clearFailure()
        compare(session.failure, "")
    }

    /**
     * Получив пустой список, можно сразу создать вкладку в выбранном чате.
     * После закрытия продолжаем опрос и сохраняем право открыть новую.
     */
    function test_emptyListAndPrepare() {
        session.watching = true
        verify(!session.listed)
        channel.received({tabs: []})
        verify(session.listed)
        compare(session.tabs.length, 0)
        const url = "https://example.test/"
        verify(session.send("prepare", {url}))
        compare(channel.last.chatId, "chosen")
        compare(channel.last.url, url)
        channel.received({tab: chat})
        compare(channel.last.kind, "status")
        channel.received({tabs: [chat]})
        frame()
        verify(session.send("close"))
        channel.received({closed: true})
        compare(channel.last.kind, "status")
        channel.received({tabs: []})
        verify(session.listed)
        compare(session.selected, "")
        compare(session.image, "")
        verify(!session.canInput)
        verify(session.send("prepare", {url}))
    }

    /**
     * Мутацию нельзя затереть фоновым опросом. После ошибки запрашивается
     * свежий снимок, а текст ввода не повторяется.
     */
    function test_input() {
        session.watching = true
        list()
        frame()
        verify(session.send("type", {text: "test"}))
        compare(session.frameId, "")
        verify(session.writing)
        session.refresh()
        verify(!session.send("type", {text: "test"}))
        compare(channel.last.frameId, "one")
        compare(channel.last.kind, "type")
        channel.received({error: "expired"})
        compare(session.failure, "browserStale")
        compare(session.image, "")
        session.refresh()
        compare(channel.last.kind, "status")
        verify(!channel.last.text)
        list()
        frame()
        compare(session.failure, "browserStale")
        verify(session.send("resume"))
        compare(session.failure, "")
        compare(channel.last.pageEpoch, 2)
        compare(channel.last.grantEpoch, 5)
    }
}
