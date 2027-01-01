import QtQuick
import QtMultimedia
import GrigDesk.Video 1.0

// Встречи и чат открывают этот модуль только при наличии Qt Multimedia.
// Загрузка и сохранение файлов работают и в сборке без плеера.
Item {
    id: surface
    property alias volume: audio.volume
    property alias muted: audio.muted
    property alias rate: player.playbackRate
    property string opened: ""
    property int pending: -1
    property bool resume: false
    property bool failed: false
    property bool checkFirstFrame: false
    property bool receivedFrame: false
    readonly property bool waitingForFrame: checkFirstFrame && player.hasVideo && !receivedFrame && !failed
    readonly property bool software: GraphicsInfo.api === GraphicsInfo.Software
    readonly property bool playing: player.playing
    readonly property alias position: player.position
    readonly property alias duration: player.duration
    readonly property real fraction: duration > 0 ? position / duration : 0
    readonly property alias seekable: player.seekable
    readonly property alias hasVideo: player.hasVideo
    readonly property alias hasAudio: player.hasAudio
    readonly property bool audioOnly: player.hasAudio && !player.hasVideo
    signal tick(real seconds)
    signal ended()

    // У встречи общая шкала нескольких файлов. У чата перемотка идёт
    // в миллисекундах текущей записи и сохраняет состояние паузы.
    function seek(value) {
        if (player.seekable) {
            player.position = Math.max(0, Math.min(value, player.duration))
        }
    }

    // Отложенный переход применяется после открытия источника, когда
    // проигрыватель уже знает длительность и поддерживает перемотку.
    function open(url, seconds, start) {
        const offset = Math.max(0, Math.round(seconds * 1000))
        if (opened === url && !failed) {
            if (pending >= 0) {
                pending = offset
                resume = start
            } else {
                player.position = offset
                play(start)
            }
            return
        }
        // stop() прежней записи тоже может синхронно дать LoadedMedia.
        // До завершения остановки не публикуем позицию новой части.
        pending = -1
        player.stop()
        if (failed) {
            player.source = ""
        }
        failed = false
        receivedFrame = false
        opened = url
        resume = start
        pending = offset
        player.source = url
    }

    // Пока загружается следующая часть, меняется только намерение.
    // После готовности проигрывателя оно применяется к новому файлу.
    function play(value) {
        resume = value
        if (pending < 0) {
            if (value) {
                player.play()
            } else {
                player.pause()
            }
        }
    }

    VideoOutput {
        id: screen
        visible: !surface.software
        anchors.fill: parent
        fillMode: VideoOutput.PreserveAspectFit
        endOfStreamPolicy: VideoOutput.KeepLastFrame
    }

    SoftwareVideo {
        id: painted
        visible: surface.software
        anchors.fill: parent
    }

    // Некоторые декодеры доходят до конца файла без ошибки и без единого кадра.
    // После первого кадра отключаем наблюдение, чтобы не вызывать QML на каждом.
    Connections {
        id: frames
        target: !surface.checkFirstFrame || surface.receivedFrame ? null
            : surface.software ? painted.videoSink() : screen.videoSink
        function onVideoFrameChanged() {
            if (painted.hasFrame(frames.target)) {
                surface.receivedFrame = true
            }
        }
    }
    // У ролика со звуком шкала может идти до конца за счёт звуковой дорожки.
    // Считаем только время воспроизведения уже загруженной записи без картинки.
    Timer {
        interval: 5000
        running: surface.waitingForFrame && player.playing
        onTriggered: {
            surface.failed = true
            player.pause()
        }
    }

    MediaPlayer {
        id: player
        objectName: "videoNativePlayer"
        videoOutput: surface.software ? painted : screen
        audioOutput: AudioOutput { id: audio }
        onErrorOccurred: surface.failed = true

        onMediaStatusChanged: {
            if (player.mediaStatus === MediaPlayer.EndOfMedia && surface.pending < 0) {
                if (surface.waitingForFrame) {
                    surface.failed = true
                }
                surface.ended()
            } else if (player.mediaStatus === MediaPlayer.LoadedMedia && surface.pending >= 0) {
                const offset = surface.pending
                position = offset
                surface.pending = -1
                if (surface.resume) {
                    play()
                } else {
                    pause()
                }
            }
        }

        onPositionChanged: value => {
            if (surface.pending < 0 && playing && player.mediaStatus !== MediaPlayer.EndOfMedia) {
                surface.tick(value / 1000)
            }
        }
    }
}
