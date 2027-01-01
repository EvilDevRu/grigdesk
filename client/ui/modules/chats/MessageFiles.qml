pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Flow {
    id: chips
    required property var files
    required property var desk
    property string searchTerm: ""
    spacing: Skin.space.sm

    Repeater {
        model: chips.files
        delegate: Rectangle {
            id: file
            required property string fileName
            required property string mediaFile
            required property bool audioFile
            readonly property bool playable: !!mediaFile && chips.desk.localMode
            readonly property bool playing: playable && chips.desk.media.current === mediaFile
                && chips.desk.media.playing

            width: player.active ? chips.width
                : Math.min(chips.width, contents.implicitWidth + Skin.space.xxl)
            height: contents.implicitHeight + 2 * Skin.space.sm + (player.active ? player.height : 0)
            border.color: Skin.colors.line
            radius: Skin.radius.md
            color: Skin.colors.side
            RowLayout {
                id: contents
                anchors.horizontalCenter: parent.horizontalCenter
                y: Skin.space.sm
                width: Math.max(0, parent.width - Skin.space.xxl)
                spacing: Skin.space.sm
                Glyph {
                    visible: !file.playable || player.active
                    name: player.active ? "volume" : Format.isChatImage(file.fileName) ? "image"
                        : /\.(csv|xlsx?|tsv)$/i.test(file.fileName) ? "tableGrid" : "file"
                    ink: Skin.colors.accent
                    size: Skin.sizes.iconSmall
                }
                DeskButton {
                    objectName: player.active ? "" : "chatAttachmentPlay"
                    visible: file.playable && !player.active
                    enabled: file.playable && chips.desk.media.available
                    flatStyle: true
                    symbol: file.playing ? "pause" : "play"
                    ink: Skin.colors.accent
                    description: (file.playing ? chips.desk.labels.boardPause
                        : chips.desk.labels.chatMediaPlay) + " · " + file.fileName
                    onClicked: chips.desk.media.play(file.mediaFile, file.fileName)
                }
                MessageText {
                    desk: chips.desk
                    selectByMouse: false
                    searchTerm: chips.searchTerm
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: file.fileName
                    color: Skin.colors.soft
                    font.pixelSize: Skin.text.caption
                }
                DeskButton {
                    objectName: "chatAttachmentSave"
                    visible: file.playable
                    enabled: file.playable && chips.desk.media.available
                    flatStyle: true
                    symbol: "download"
                    description: chips.desk.labels.chatMediaSave + " · " + file.fileName
                    onClicked: chips.desk.media.choose(file.mediaFile, file.fileName)
                }
            }
            Loader {
                id: player
                anchors.horizontalCenter: parent.horizontalCenter
                y: contents.y + contents.height
                width: contents.width
                active: file.playable && file.audioFile
                sourceComponent: MessageAudio {
                    media: chips.desk.media
                    path: file.mediaFile
                    name: file.fileName
                    toggleName: "chatAttachmentPlay"
                    trackName: "chatAttachmentSeek"
                }
            }
        }
    }
}
