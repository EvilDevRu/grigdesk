pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/modules/chats" as Chats

TestCase {
    id: test
    name: "ChatStepImages"

    QtObject {
        id: desk
        property string chatId: "chat"
        property int port: 1
        property var session: null
        readonly property var labels: ({
            chatImageMissing: "Нет картинки",
            chatImageOpen: "Открыть"
        })
        readonly property var readers: ({history: reader})
        readonly property var imageViewer: ({frame: null})
    }
    QtObject {
        id: reader
        signal received(var page)
        function chatImage(owner, chatId, path) {
            return ""
        }
    }
    Chats.Pages {
        id: history
        reader: reader
    }
    Chats.ChatStepImages {
        id: images
        desk: desk
        pages: history
    }
    component Place: Item {
        property string path: "art/first.png"
        property var picture: null
    }
    Place {
        id: active
    }
    Place {
        id: saved
    }

    function init() {
        failOnWarning(/.*/)
        desk.session = {
            progress: {
                turn: {runId: "turn"}
            }
        }
        saved.path = active.path
        active.picture = images.attach(active, "turn", "read", true)
    }

    /**
     * Тесты оставляют разные строки владельцами кадра. Освобождаем обе
     * и ждём удаления созданных объектов до проверки следующего сценария.
     */
    function cleanup() {
        images.release(active)
        images.release(saved)
        history.beforeChange("reset")
        wait(0)
    }

    /**
     * Сервер успел прислать итог раньше завершения опроса. Исчезновение
     * индикатора не должно забрать уже показанное в истории превью.
     */
    function test_historyFirst() {
        saved.picture = images.attach(saved, "turn", "read", false)
        verify(saved.picture === active.picture)
        images.release(active)
        wait(0)
        verify(saved.picture.parent === saved)
        compare(images.pending.size, 0)
    }

    function test_closeStep() {
        images.release(active)
        compare(images.pending.size, 0)
        tryCompare(active, "picture", null)
    }

    /**
     * Пока ответ в пути, превью остаётся доступным для передачи.
     * После сброса истории его нельзя выдать даже по тому же ключу.
     */
    function test_reset() {
        desk.session = {progress: null}
        images.release(active)
        compare(images.pending.size, 1)
        history.beforeChange("reset")
        compare(images.pending.size, 0)
        tryCompare(active, "picture", null)
    }

    /**
     * Даже при совпадении имени файла не передаём кадр в другой вызов,
     * запуск или разговор. Новый путь тоже требует собственной загрузки.
     */
    function test_sourceScope() {
        desk.session = {progress: null}
        images.release(active)

        saved.picture = images.attach(saved, "turn", "other", false)
        verify(saved.picture !== active.picture)
        images.release(saved)
        saved.picture = images.attach(saved, "other", "read", false)
        verify(saved.picture !== active.picture)
        images.release(saved)

        saved.path = "art/second.png"
        saved.picture = images.attach(saved, "turn", "read", false)
        verify(saved.picture !== active.picture)
        images.release(saved)

        saved.path = active.path
        desk.port = 2
        saved.picture = images.attach(saved, "turn", "read", false)
        verify(saved.picture !== active.picture)
        images.release(saved)
        desk.port = 1

        desk.chatId = "other"
        saved.picture = images.attach(saved, "turn", "read", false)
        verify(saved.picture !== active.picture)
        desk.chatId = "chat"
    }
}
