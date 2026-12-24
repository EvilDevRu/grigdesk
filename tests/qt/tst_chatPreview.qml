import QtQuick
import QtTest
import "../../client/ui/modules/chats" as Chats

TestCase {
    id: test
    name: "ChatPreview"

    QtObject {
        id: reader
        property int calls: 0
        property int resets: 0
        property var request: null
        property string opened: ""
        signal received(var page)
        signal invalidated()

        function fetch(query) {
            calls++
            request = query
        }

        function reset() {
            resets++
            invalidated()
        }

        function openWebLink(url) {
            opened = url
            return true
        }
    }

    Chats.ChatPreview {
        id: preview
        reader: reader
        port: 18500
        chatId: "first"
    }

    SignalSpy {
        id: errors
        target: preview
        signalName: "problem"
    }

    function init() {
        preview.cancel()
        preview.port = 18500
        preview.chatId = "first"
        reader.calls = 0
        reader.resets = 0
        reader.opened = ""
        errors.clear()
    }

    function test_explicitClick() {
        compare(reader.calls, 0)
        preview.open("/example.html")
        preview.open("/other.html")
        compare(reader.calls, 1)
        compare(reader.request.kind, "visualization")
        compare(reader.request.text, "/example.html")
        compare(reader.request.chatId, "first")
        verify(!preview.available)
        reader.received({previewUrl: "http://127.0.0.1:18501/view"})
        compare(reader.opened, "http://127.0.0.1:18501/view")
        verify(preview.available)
    }

    function test_changeContext() {
        preview.open("/example.html")
        preview.chatId = "second"
        reader.received({previewUrl: "http://127.0.0.1:18501/test"})
        compare(reader.resets, 1)
        compare(reader.opened, "")
        preview.open("/other.html")
        preview.port = 0
        compare(reader.resets, 2)
        reader.received({previewUrl: "http://127.0.0.1:18501/test"})
        compare(reader.opened, "")
        preview.open("/ignored.html")
        compare(reader.calls, 2)
        verify(!preview.available)
    }

    function test_unavailable() {
        preview.open("/example.html")
        reader.received({error: "missing", previewUrl: "http://127.0.0.1:18501/test"})
        compare(reader.opened, "")
        compare(errors.count, 2)
        compare(errors.signalArguments[0][0], "")
        compare(errors.signalArguments[1][0], "chatVisualizationMissing")
        verify(preview.available)
    }
}
