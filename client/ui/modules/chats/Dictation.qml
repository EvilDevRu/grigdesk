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
    property bool more: false
    property string transcript: ""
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

    /**
     * Вставляем результат один раз в последнюю редакцию исходного черновика.
     * При обрыве показываем ошибку и сохраняем уже распознанную часть текста.
     */
    function finish(error) {
        if (more) {
            microphone.discardParts()
            more = false
        }
        if (transcript) {
            drafts.append(destination, transcript)
        }
        if (error || !transcript) {
            failed(error || "speechUnavailable")
        }
        transcript = ""
        transcribing = false
    }

    // Подтверждение создания меняет ключ того же черновика.
    // Если адрес записи уже перенесён, продолжаем диктовку.
    onChatIdChanged: {
        if (chatId !== destination) {
            cancel()
        }
    }
    onActiveChanged: {
        if (!active) {
            cancel()
        }
    }

    property Connections capture: Connections {
        target: voice.microphone
        function onCaptured(pcm, cancelled, hasMore) {
            voice.transcribing = !cancelled && !!pcm
            voice.recording = false
            if (cancelled) {
                return
            }
            if (!pcm) {
                voice.finish("noAudio")
                return
            }
            voice.more = hasMore
            voice.reader.fetch({
                module: "chats",
                kind: "transcribe",
                pcm: pcm
            })
        }
    }

    property Connections recognition: Connections {
        target: voice.reader
        function onInvalidated() {
            if (voice.transcribing) {
                voice.finish("speechUnavailable")
            }
        }

        /**
         * Не ставим весь звук в очередь сразу. Тихую часть без текста пропускаем,
         * а занятость и адресата сохраняем до ответа на последний запрос.
         */
        function onReceived(page) {
            if (!voice.transcribing) {
                return
            }
            if (page.error) {
                voice.finish(page.error)
                return
            }
            if (page.details) {
                voice.transcript += (voice.transcript ? " " : "") + page.details
            }
            if (voice.more) {
                voice.microphone.nextPart()
            } else {
                voice.finish("")
            }
        }
    }
}
