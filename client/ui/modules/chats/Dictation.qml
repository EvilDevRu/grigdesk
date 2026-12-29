import QtQuick

QtObject {
    id: voice
    required property var microphone
    required property var reader
    required property DraftStore drafts
    required property string chatId
    required property bool active
    required property bool localMode
    readonly property bool available: localMode && !!microphone
    readonly property bool busy: recording || transcribing
    property bool recording: false
    property bool transcribing: false
    property string destination: ""
    signal failed(string reason)

    /**
     * Запоминаем адресата при старте микрофона. Пока идёт распознавание,
     * новую запись начать нельзя, а исходный черновик можно редактировать.
     */
    function toggle() {
        if (recording) {
            microphone.stop(false)
        } else if (active && available && chatId && !transcribing) {
            destination = chatId
            recording = true
            microphone.start()
        }
    }

    function cancel() {
        if (recording) {
            microphone.stop(true)
        }
    }

    onChatIdChanged: cancel()
    onActiveChanged: {
        if (!active) {
            cancel()
        }
    }

    property Connections capture: Connections {
        target: voice.microphone
        function onCaptured(pcm, cancelled) {
            voice.recording = false
            if (cancelled) {
                return
            }
            if (!pcm) {
                voice.failed("noAudio")
                return
            }
            voice.transcribing = true
            voice.reader.fetch({
                module: "chats",
                kind: "transcribe",
                pcm: pcm
            })
        }
    }

    property Connections recognition: Connections {
        target: voice.reader
        function onReceived(page) {
            voice.transcribing = false
            if (page.error) {
                voice.failed(page.error)
                return
            }
            voice.drafts.append(voice.destination, page.details)
        }
    }
}
