pragma ComponentBehavior: Bound
import QtQuick

// Студия и редактор сцен играют одну проверенную временную копию через
// обычную очередь окна. В плеер попадает только URL, выданный мостом Qt.
Item {
    id: preview
    required property var reader
    required property bool multimedia
    property string project: ""
    property string current: ""
    property string file: ""
    property string failure: ""
    property bool loading: false
    property real offset: 0

    readonly property var player: engine.item
    readonly property bool ready: !!file
    readonly property bool external: !multimedia || !!player?.failed || engine.status === Loader.Error
    readonly property bool playing: !!player?.playing
    readonly property real fraction: player?.fraction || 0

    visible: false

    // Повторный выбор того же дубля управляет паузой, нажатие по огибающей
    // начинает воспроизведение с указанной позиции без второй загрузки.
    function play(id, seconds = -1) {
        if (!id || !reader) {
            return
        }
        if (current === id && file) {
            if (external) {
                if (!reader.playChatMedia()) {
                    failure = "filmNoPlayer"
                }
            } else if (player && seconds >= 0) {
                player.open(file, seconds, true)
            } else if (player) {
                player.play(!player.playing)
            }
            return
        }
        reset()
        current = id
        offset = Math.max(0, seconds)
        loading = reader.fetchFilm(project, id, "wav", "")
        if (!loading) {
            failure = "incompleteDownload"
        }
    }

    // Очередь принадлежит только этому плееру. При выходе со страницы
    // останавливаем звук и отпускаем временный каталог предыдущей машины.
    function reset(cancel = true) {
        const used = !!current
        loading = false
        file = ""
        current = ""
        failure = ""
        if (used && cancel && reader) {
            reader.reset()
        }
    }

    onProjectChanged: reset()
    Component.onDestruction: reset()

    Loader {
        id: engine
        active: !!preview.file && preview.multimedia
        source: "MediaSurface.qml"
        onLoaded: item.open(preview.file, preview.offset, true)
    }
    Connections {
        target: preview.reader
        function onInvalidated() {
            preview.reset(false)
        }
        function onReceived(page) {
            if (!preview.loading) {
                return
            }
            preview.loading = false
            if (page.error || !page.mediaUrl) {
                preview.failure = page.error || "incompleteDownload"
                return
            }
            preview.file = page.mediaUrl.toString()
            if (!preview.multimedia) {
                preview.play(preview.current)
            }
        }
    }
}
