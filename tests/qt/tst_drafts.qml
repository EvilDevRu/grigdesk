import QtQuick
import QtCore
import QtTest
import "../../client/ui/modules/chats" as Chats

TestCase {
    id: test
    name: "ChatDrafts"

    readonly property string category: "chatDrafts_" + Date.now()

    Component {
        id: factory
        Chats.DraftStore {
            port: 8140
            storage: Settings {
                location: StandardPaths.writableLocation(StandardPaths.AppConfigLocation) + "/draft-test.ini"
                category: test.category
            }
        }
    }

    function open() {
        return createTemporaryObject(factory, test)
    }

    /**
     * Все изменения попадают в один интервал записи, но в разные чаты.
     * Порядок удалённых машин во втором окне отличается от первого.
     */
    function test_connections() {
        failOnWarning(/.*/)
        const first = open()
        first.put("a", "местный", ["file:///example.png"])
        first.put("b", "другой чат", [])
        first.port = -1
        first.remoteKey = "one"
        first.put("a", "удалённый", [])
        first.remoteKey = "two"
        first.put("a", "второй сервер", [])
        first.port = 0
        first.put("a", "демо", [])
        tryVerify(() => !first.save.running)

        const next = open()
        compare(next.get("a").text, "местный")
        compare(next.get("a").files, [])
        compare(next.get("b").text, "другой чат")
        next.port = 8141
        compare(next.get("a").text, "")
        next.port = -1
        compare(next.get("a").text, "")
        next.remoteKey = "two"
        compare(next.get("a").text, "второй сервер")
        next.port = -2
        next.remoteKey = "one"
        compare(next.get("a").text, "удалённый")
        next.port = 0
        compare(next.get("a").text, "")
    }

    /**
     * Запоздалая квитанция не стирает правки. Подтверждение последней
     * редакции очищает профиль до закрытия, включая отложенную запись.
     */
    function test_receipt() {
        failOnWarning(/.*/)
        const first = open()
        first.put("receipt", "исходный", [])
        first.flush()
        first.put("receipt", "следующий", [])
        first.acknowledge({
            chatId: "receipt",
            text: "исходный"
        })
        first.flush()

        const next = open()
        compare(next.get("receipt").text, "следующий")
        next.append("receipt", "ответ")
        next.acknowledge({
            chatId: "receipt",
            text: "следующий ответ"
        })
        compare(open().get("receipt").text, "")
        verify(!next.save.running)
    }

    /**
     * Если диск отклонил удаление, повторное чтение вернёт старую строку.
     * После квитанции ни список, ни поле не должны её восстановить.
     */
    function test_clearWhenStorageRefuses() {
        failOnWarning(/.*/)
        const store = open()
        store.removeStoredText = name => false
        const job = {chatId: "blocked", text: "отправлено"}
        store.put("sibling", "сосед", [])
        store.put("blocked", job.text, [])
        store.flush()
        compare(store.storage.value(store.key("blocked")), job.text)

        store.acknowledge(job)
        compare(store.storage.value(store.key("blocked")), job.text)
        compare(store.get("blocked").text, "")
        compare(store.get("sibling").text, "сосед")
        store.port = 8141
        store.put("blocked", "другая машина", [])
        store.port = 8140
        compare(store.get("blocked").text, "")

        store.put("blocked", "следующая реплика", [])
        store.acknowledge(job)
        compare(store.get("blocked").text, "следующая реплика")
    }

    /**
     * Профиль может исчезнуть до окончания отложенной записи.
     * При восстановлении хранилища текст ещё можно сохранить.
     */
    function test_flushWithoutStorage() {
        failOnWarning(/.*/)
        const store = open()
        const storage = store.storage
        store.put("delayed", "черновик", [])

        store.storage = null
        store.flush()
        compare(store.pending.size, 1)

        store.storage = storage
        store.flush()
        compare(open().get("delayed").text, "черновик")
    }
}
