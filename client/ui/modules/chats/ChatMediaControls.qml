pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

RowLayout {
    id: bar
    required property var session
    readonly property var labels: session.labels
    readonly property var player: session.player
    readonly property bool compact: width < Skin.limits.conversation
    readonly property bool inCard: !!session.videoCard && !session.expanded
    readonly property bool showTime: !!player?.duration && !session.external

    spacing: Skin.space.sm

    AudioPlayer {
        id: playback
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        spacing: Skin.space.sm
        session: bar.session
        labels: bar.labels
        trackId: bar.session.current
        stacked: true
        toggleName: "chatMediaToggle"
        toggleVisible: !!trackId && (!bar.session.pending || bar.session.ready)
        trackName: "chatMediaSeek"
        trackVisible: !!bar.player && !bar.session.external && !bar.session.pending
        onRequested: bar.session.ready ? bar.session.toggle()
            : bar.session.play(bar.session.current, bar.session.currentTitle, bar.session.videoCard)

        details: [
            RowLayout {
                Layout.fillWidth: true
                spacing: Skin.space.sm
                Caption {
                    objectName: "chatMediaTitle"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: bar.session.title
                    visible: !bar.inCard && !!text && (!bar.showTime
                        || parent.width >= timer.implicitWidth + Skin.sizes.button * 2)
                    font.weight: Skin.text.strong
                    elide: Text.ElideMiddle
                }
                Caption {
                    id: timer
                    visible: bar.showTime
                    Layout.minimumWidth: 0
                    text: playback.clock
                    font.pixelSize: Skin.text.caption
                    color: Skin.colors.muted
                    elide: Text.ElideRight
                }
            },
            Caption {
                objectName: "chatMediaStatus"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                visible: !!text
                wrapMode: Text.Wrap
                font.pixelSize: Skin.text.caption
                color: bar.session.failure || bar.player?.failed ? Skin.colors.warn : Skin.colors.soft
                text: bar.session.status
            },
            ProgressTrack {
                Layout.fillWidth: true
                visible: !!bar.session.pending
                indeterminate: true
                description: bar.labels.filmDownloading
                value: 0
            }
        ]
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
        objectName: "chatMediaStudio"
        visible: bar.session.canImport
        enabled: bar.session.available
        symbol: "sound"
        text: bar.compact ? "" : bar.labels.soundToStudio
        description: bar.labels.soundToStudio
        onClicked: bar.session.toStudio(bar.session.chatId, bar.session.current, bar.session.currentTitle)
    }
    DeskButton {
        objectName: "chatMediaSave"
        visible: !bar.inCard && !!bar.session.current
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
