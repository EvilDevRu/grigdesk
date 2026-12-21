import QtQuick
import QtMultimedia
import GrigDesk.Video 1.0

// Модуль загружается отдельно от страницы. Устройство без мультимедиа
// всё равно может загружать записи, читать реплики и ставить задачи.
Item {
    id: surface
    property alias volume: audio.volume
    property alias muted: audio.muted
    property alias rate: player.playbackRate
    property string opened: ""
    property int pending: -1
    property bool resume: false
    property bool failed: false
    readonly property bool software: GraphicsInfo.api === GraphicsInfo.Software
    readonly property bool playing: player.playing
    readonly property bool audioOnly: player.hasAudio && !player.hasVideo
    signal tick(real seconds)
    signal ended()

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

    MediaPlayer {
        id: player
        objectName: "videoNativePlayer"
        videoOutput: surface.software ? painted : screen
        audioOutput: AudioOutput { id: audio }
        onErrorOccurred: surface.failed = true

        onMediaStatusChanged: {
            if (player.mediaStatus === MediaPlayer.EndOfMedia && surface.pending < 0) {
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
