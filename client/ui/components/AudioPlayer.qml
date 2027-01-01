pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../services"
import "../theme"

// Одна сессия обслуживает несколько строк. Только выбранная запись получает
// состояние MediaSurface. Загрузкой и временем жизни файла распоряжается владелец.
RowLayout {
    id: bar
    required property var session
    required property string trackId
    required property var labels

    property string title: ""
    property alias toggleName: toggle.objectName
    property alias toggleVisible: toggle.visible
    property alias trackVisible: track.visible
    property string trackName: ""
    property alias details: details.data
    property bool stacked: false
    property bool primary: true
    property color ink: Skin.colors.accent
    property var peaks: []
    property real durationMs: 0
    property string language: ""

    readonly property bool current: !!trackId && session.current === trackId
    readonly property var player: current ? session.player : null
    readonly property bool loading: current && session.loading
    readonly property bool external: current && session.ready && session.external
    readonly property bool playing: current && session.playing
    readonly property bool retry: current && !session.ready && !!session.failure
    readonly property bool wave: !!peaks?.length && durationMs > 0
    readonly property string clock: durationMs > 0
        ? Format.audioTime((player?.fraction || 1) * durationMs / 1000, language)
        : Format.mediaTime((player?.position || 0) / 1000)
            + (player?.duration ? " / " + Format.mediaTime(player.duration / 1000) : "")

    // Как в AudioPreview, отрицательная позиция переключает паузу.
    // По огибающей можно начать с нужной секунды ещё до загрузки файла.
    signal requested(real seconds)

    spacing: Skin.space.md

    DeskButton {
        id: toggle
        readonly property string actionLabel: bar.loading ? bar.labels.filmDownloading
            : bar.retry ? bar.labels.retry : bar.external ? bar.labels.chatMediaExternal
            : bar.playing ? bar.labels.boardPause : bar.labels.chatMediaPlay
        Layout.preferredHeight: bar.wave && details.visible ? Skin.sizes.navigation : Skin.sizes.button
        Layout.preferredWidth: Layout.preferredHeight
        cornerRadius: width / 2
        primary: bar.primary
        enabled: !!bar.trackId && !bar.session.loading
        symbol: bar.loading ? "loader" : bar.retry ? "refresh" : bar.external ? "external"
            : bar.playing ? "pause" : "play"
        description: actionLabel + (bar.title ? " · " + bar.title : "")
        onClicked: bar.requested(-1)
    }

    GridLayout {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        columns: bar.stacked ? 1 : 2
        rowSpacing: bar.wave ? Skin.space.sm : Skin.space.xs
        columnSpacing: Skin.space.xl

        ColumnLayout {
            id: details
            visible: children.length > 0
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.preferredWidth: Skin.sizes.choiceWidth
            Layout.maximumWidth: bar.stacked ? Infinity : Skin.sizes.agentWidth
            spacing: Skin.space.xs
        }
        Loader {
            id: track
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.preferredWidth: Skin.sizes.editorMin
            Layout.preferredHeight: !bar.wave && bar.stacked ? implicitHeight
                : details.visible && !bar.stacked ? Skin.sizes.navigation : Skin.sizes.field
            sourceComponent: bar.wave ? waveform : slider
        }
    }
    Caption {
        Layout.minimumWidth: 0
        Layout.maximumWidth: bar.width / 2
        visible: !bar.stacked
        text: bar.clock
        font.pixelSize: bar.durationMs ? Skin.text.label : Skin.text.caption
        color: details.visible ? (bar.primary ? Skin.colors.ink : Skin.colors.soft) : Skin.colors.muted
    }

    Component {
        id: waveform
        SoundWave {
            objectName: bar.trackName
            levels: bar.peaks
            active: bar.primary
            ink: bar.ink
            progress: bar.player?.fraction || 0
            enabled: !bar.session.loading
            onSeek: value => bar.requested(value * bar.durationMs / 1000)
        }
    }
    Component {
        id: slider
        MediaSlider {
            objectName: bar.trackName
            Accessible.name: bar.labels.videoSeek
            enabled: !!bar.player?.seekable && !bar.external
            to: bar.player?.duration || 1
            value: bar.player?.position || 0
            onMoved: bar.player.seek(Math.round(value))
        }
    }
}
