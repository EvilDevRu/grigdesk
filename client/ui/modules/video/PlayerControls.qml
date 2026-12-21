pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

RowLayout {
    id: bar
    required property var player
    readonly property var labels: player.labels
    readonly property var clock: player.clock
    readonly property bool compact: !!player.draft
    readonly property bool slim: width < Skin.limits.form
    spacing: slim ? Skin.space.tiny : Skin.space.md
    height: Skin.sizes.button

    DeskButton {
        objectName: "videoPlay"
        flatStyle: true
        symbol: bar.player.playing ? "pause" : "play"
        iconSize: Skin.sizes.iconAction
        ink: Skin.colors.accent
        description: bar.player.playing ? bar.labels.boardPause : bar.labels.videoPlay
        enabled: bar.player.ready && bar.player.playable
        onClicked: bar.player.toggle()
    }

    Repeater {
        model: bar.compact ? [] : [-10, 10]
        DeskButton {
            required property int modelData
            flatStyle: true
            symbol: modelData > 0 ? "advance" : "rewind"
            description: modelData > 0 ? bar.labels.videoForward : bar.labels.videoRewind
            iconSize: Skin.sizes.iconAction
            onClicked: bar.player.move(bar.player.position + modelData)
        }
    }
    Caption {
        objectName: "videoTime"
        text: bar.clock.time(bar.player.position - bar.player.start)
        font.weight: Skin.text.strong
        font.pixelSize: bar.slim ? Skin.text.caption : Skin.text.body
    }
    Caption {
        visible: bar.width >= Skin.limits.textTools || bar.compact
        text: "/  " + bar.clock.time(bar.player.end - bar.player.start)
        color: Skin.colors.muted
    }
    SpeechTrack {
        Layout.fillWidth: true
        Layout.leftMargin: Skin.space.sm
        Layout.rightMargin: Skin.space.sm
        visible: bar.compact
        compact: true
        session: bar.player.session
        start: bar.player.start
        end: bar.player.end
        position: bar.player.position
        onSeek: at => bar.player.move(at)
    }
    Item {
        Layout.fillWidth: true
        visible: !bar.compact
    }

    DeskButton {
        visible: !bar.compact && !bar.slim && !bar.player.session.demo
        flatStyle: true
        enabled: bar.player.playable
        symbol: bar.clock.muted || !bar.clock.volume ? "muted" : "volume"
        description: bar.clock.muted ? bar.labels.videoUnmute : bar.labels.videoMute
        onClicked: bar.clock.muted = !bar.clock.muted
    }
    Slider {
        id: volume
        objectName: "videoVolume"
        Layout.preferredWidth: Skin.sizes.videoVolume
        visible: !bar.compact && bar.width > Skin.limits.header && !bar.player.session.demo
        enabled: bar.player.playable
        Accessible.name: bar.labels.videoVolume
        value: bar.clock.volume
        onMoved: {
            bar.clock.muted = false
            bar.clock.volume = value
        }
        background: Item {
            x: volume.leftPadding
            y: (volume.height - height) / 2
            width: volume.availableWidth
            height: Skin.sizes.mark

            Rectangle {
                anchors.fill: parent
                radius: height / 2
                color: Skin.colors.line
            }
            Rectangle {
                width: parent.width * volume.visualPosition
                height: parent.height
                radius: height / 2
                color: bar.clock.muted ? Skin.colors.muted : Skin.colors.accent
            }
        }
        handle: Rectangle {
            x: volume.leftPadding + volume.visualPosition * (volume.availableWidth - width)
            y: (volume.height - height) / 2
            implicitWidth: volume.pressed || volume.visualFocus ? Skin.sizes.iconArrow : Skin.sizes.dot
            implicitHeight: implicitWidth
            radius: width / 2
            color: bar.clock.muted ? Skin.colors.muted : Skin.colors.ink
        }
    }
    DeskButton {
        visible: !bar.compact
        enabled: bar.player.playable
        flatStyle: true
        text: bar.clock.rate + "×"
        description: bar.labels.videoSpeed
        onClicked: bar.clock.rate = bar.clock.rate < 2 ? bar.clock.rate + 0.25 : 0.75
    }
    DeskButton {
        visible: !bar.compact
        flatStyle: true
        symbol: bar.player.expanded ? "collapse" : "expand"
        description: bar.player.expanded ? bar.labels.videoCollapse : bar.labels.videoExpand
        onClicked: bar.player.expand()
    }
}
