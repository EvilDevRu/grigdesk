pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

RowLayout {
    id: bar
    required property var session
    readonly property var labels: session.labels
    readonly property var player: session.player
    readonly property bool compact: width < Skin.limits.conversation
    readonly property bool showTime: !!player?.duration && !session.external
    readonly property string time: Format.mediaTime((player?.position || 0) / 1000)
        + " / " + Format.mediaTime((player?.duration || 0) / 1000)

    spacing: Skin.space.sm

    DeskButton {
        objectName: "chatMediaToggle"
        visible: !!bar.session.current && (!bar.session.pending || bar.session.ready)
        symbol: !bar.session.ready ? "refresh" : bar.session.external ? "external"
            : bar.session.playing ? "pause" : "play"
        primary: true
        description: !bar.session.ready ? bar.labels.retry
            : bar.session.external ? bar.labels.chatMediaExternal
            : bar.session.playing ? bar.labels.boardPause : bar.labels.chatMediaPlay
        onClicked: bar.session.ready ? bar.session.toggle()
            : bar.session.play(bar.session.current, bar.session.currentTitle)
    }
    ColumnLayout {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        spacing: Skin.space.xs
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.sm
            Caption {
                objectName: "chatMediaTitle"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: bar.session.title
                visible: !!text && (!bar.showTime
                    || parent.width >= timer.implicitWidth + Skin.sizes.button * 2)
                font.weight: Skin.text.strong
                elide: Text.ElideMiddle
            }
            Caption {
                id: timer
                visible: bar.showTime
                Layout.minimumWidth: 0
                text: bar.time
                font.pixelSize: Skin.text.caption
                color: Skin.colors.muted
                elide: Text.ElideRight
            }
        }
        Caption {
            objectName: "chatMediaStatus"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            visible: !!text
            wrapMode: Text.Wrap
            font.pixelSize: Skin.text.caption
            color: bar.session.failure || bar.player?.failed ? Skin.colors.warn : Skin.colors.soft
            text: bar.session.failure || (bar.session.pending ? bar.labels.filmDownloading
                : bar.session.downloaded ? bar.labels.filmDownloaded
                : bar.player?.failed ? bar.labels.chatMediaFallback
                : bar.session.external && bar.session.ready ? bar.labels.chatMediaExternal : "")
        }
        ProgressTrack {
            Layout.fillWidth: true
            visible: !!bar.session.pending
            indeterminate: true
            description: bar.labels.filmDownloading
            value: 0
        }
        MediaSlider {
            objectName: "chatMediaSeek"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            visible: !!bar.player && !bar.session.external && !bar.session.pending
            enabled: !!bar.player?.seekable
            Accessible.name: bar.labels.videoSeek
            to: bar.player?.duration || 1
            value: bar.player?.position || 0
            onMoved: bar.player.seek(Math.round(value))
        }
    }
    DeskButton {
        objectName: "chatMediaMute"
        visible: bar.session.video && !!bar.player?.hasAudio && bar.width >= Skin.limits.textTools
        flatStyle: true
        symbol: bar.player?.muted ? "muted" : "volume"
        description: bar.player?.muted ? bar.labels.videoUnmute : bar.labels.videoMute
        onClicked: bar.player.muted = !bar.player.muted
    }
    DeskButton {
        objectName: "chatMediaFull"
        visible: bar.session.video
        flatStyle: true
        symbol: bar.session.expanded ? "restore" : "expand"
        description: bar.session.expanded ? bar.labels.chatMediaExitFull : bar.labels.chatMediaFull
        onClicked: bar.session.expand()
    }
    DeskButton {
        objectName: "chatMediaSave"
        visible: !!bar.session.current
        enabled: bar.session.available
        symbol: "download"
        text: bar.compact ? "" : bar.labels.chatMediaSave
        description: bar.labels.chatMediaSaveAs
        onClicked: bar.session.choose(bar.session.current, bar.session.currentTitle)
    }
    DeskButton {
        objectName: "chatMediaClose"
        flatStyle: true
        symbol: "close"
        description: bar.session.pending ? bar.labels.cancel : bar.labels.close
        onClicked: bar.session.reset()
    }
}
