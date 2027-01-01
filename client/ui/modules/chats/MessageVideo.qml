pragma ComponentBehavior: Bound
import QtQuick
import "../../components"

// До нажатия достаточно шкалы и кнопки. Для выбранной карточки ChatMedia
// переносит сюда уже существующий видеовыход вместе с панелью управления.
Item {
    id: clip
    required property var media
    required property string path
    required property string name
    required property string toggleName
    required property string trackName
    readonly property bool active: media.videoCard === clip

    implicitHeight: active ? media.contentHeight : idle.implicitHeight

    AudioPlayer {
        id: idle
        width: parent.width
        visible: !clip.active
        session: clip.media
        trackId: clip.path
        title: clip.name
        labels: clip.media.labels
        toggleName: clip.toggleName
        trackName: clip.trackName
        enabled: clip.media.available
        onRequested: clip.media.play(clip.path, clip.name, clip)
    }
}
