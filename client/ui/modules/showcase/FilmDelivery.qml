pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Dialogs
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: result
    required property ShowcaseSession studio
    readonly property var labels: studio.labels
    readonly property var video: studio.finalFile?.video
    readonly property var subtitles: studio.finalFile?.subtitles
    readonly property var dialog: picker.visible ? picker : null
    readonly property bool small: width < Skin.limits.panel
    readonly property bool ready: !studio.demo && !studio.busy && studio.available
    readonly property string title: studio.previous ? labels.filmPrevious : labels.filmFinal
    readonly property string detail: !video?.durationMs ? title
        : title + "  ·  " + studio.clock(video.durationMs)

    objectName: "film-delivery"
    visible: !!video
    Layout.fillWidth: true
    Layout.minimumWidth: 0
    spacing: Skin.space.sm

    // Пока открыт системный диалог, результат мог быть заменён. Имя
    // пользователь выбирает сам, а содержимое должно остаться тем же.
    function save(kind) {
        picker.kind = kind
        picker.project = studio.project.id
        picker.artifact = kind === "mp4" ? video.id : subtitles.id
        picker.open()
    }

    FileDialog {
        id: picker
        property string project: ""
        property string artifact: ""
        property string kind: "mp4"

        title: kind === "mp4" ? result.labels.filmSaveVideo : result.labels.filmSaveSrt
        fileMode: FileDialog.SaveFile
        defaultSuffix: kind
        nameFilters: [kind === "mp4" ? "MP4 (*.mp4)" : "SRT (*.srt)"]
        onAccepted: {
            const item = kind === "mp4" ? result.video : result.subtitles
            if (result.studio.project?.id === project && item?.id === artifact) {
                result.studio.download(kind, selectedFile, false)
            }
        }
    }

    Separator {
        Layout.fillWidth: true
    }
    RowLayout {
        Layout.fillWidth: true
        spacing: Skin.space.sm
        Glyph {
            name: result.studio.previous ? "history" : "finished"
            ink: result.studio.previous ? Skin.colors.pending : Skin.colors.ok
        }
        Caption {
            objectName: "film-result"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: result.studio.demo ? result.labels.filmDemoFinal : result.detail
            color: result.studio.previous ? Skin.colors.pending : Skin.colors.ok
            wrapMode: Text.Wrap
            maximumLineCount: 2
            font.weight: Skin.text.strong
        }
        DeskButton {
            objectName: "film-play"
            visible: !result.studio.demo
            enabled: result.ready
            symbol: "play"
            text: result.small ? "" : result.labels.filmWatch
            description: result.labels.filmPlayer
            onClicked: result.studio.download("mp4", "", true)
        }
        DeskButton {
            objectName: "film-save-mp4"
            visible: !result.studio.demo
            enabled: result.ready
            symbol: result.small ? "" : "save"
            text: "MP4"
            description: result.labels.filmSaveVideo
            onClicked: result.save("mp4")
        }
        DeskButton {
            objectName: "film-save-srt"
            visible: !result.studio.demo && !!result.subtitles
            enabled: result.ready
            symbol: result.small ? "" : "save"
            text: "SRT"
            description: result.labels.filmSaveSrt
            onClicked: result.save("srt")
        }
    }
}
