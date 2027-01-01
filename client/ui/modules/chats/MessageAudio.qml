pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

// Ссылка ответа и вложение используют одну очередь чата. У вложения путь
// содержит идентификатор загрузчика, поэтому отдельно передаём исходное имя.
ColumnLayout {
    id: audio
    required property var media
    required property string path
    required property string name
    required property string toggleName
    required property string trackName
    readonly property bool active: media.inMessage && media.inlineControl === audio

    spacing: Skin.space.xs

    RowLayout {
        Layout.fillWidth: true
        spacing: Skin.space.sm
        AudioPlayer {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            session: audio.media
            trackId: audio.path
            title: audio.name
            labels: audio.media.labels
            toggleName: audio.toggleName
            trackName: audio.trackName
            enabled: audio.media.available
            onRequested: audio.media.play(audio.path, audio.name, audio)
        }
        DeskButton {
            objectName: audio.active ? "chatAudioStudio" : ""
            visible: audio.active && audio.media.canImport
            enabled: audio.media.available
            symbol: "sound"
            flatStyle: true
            description: audio.media.labels.soundToStudio
            onClicked: audio.media.toStudio(audio.media.chatId, audio.path, audio.name)
        }
        DeskButton {
            objectName: audio.active ? "chatAudioClose" : ""
            visible: audio.active
            symbol: "close"
            flatStyle: true
            description: audio.media.pending ? audio.media.labels.cancel : audio.media.labels.close
            onClicked: audio.media.reset()
        }
    }
    Caption {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        visible: !!text
        text: audio.active ? audio.media.status : ""
        wrapMode: Text.Wrap
        font.pixelSize: Skin.text.caption
        color: audio.media.failure || audio.media.player?.failed ? Skin.colors.warn : Skin.colors.soft
    }
}
