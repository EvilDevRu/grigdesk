pragma ComponentBehavior: Bound
import QtCore
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Dialogs
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: media
    required property var reader
    required property int port
    required property string chatId
    required property var labels
    required property bool multimedia
    required property real maxVideoHeight

    property bool soundEnabled: false
    property bool audioFile: false
    signal toStudio(string chat, string name, string title)

    readonly property alias picker: fileDialog
    readonly property var dialog: fileDialog.visible ? fileDialog : fullScreen
    readonly property bool expanded: fullScreen.visible && !fullScreen.leaving
    readonly property bool video: !!player?.hasVideo && !external
    readonly property bool downloaded: saved.running
    readonly property real videoHeight: video
        ? Math.round(Math.min((videoCard?.width ?? width) * 9 / 16, maxVideoHeight)) : 0
    readonly property real contentHeight: controls.implicitHeight + (video ? videoHeight + Skin.space.sm : 0)
    readonly property bool available: !!port && !!chatId && !pending && !fileDialog.visible
    readonly property bool loading: !!pending && !pending.save
    readonly property bool ready: !!file.toString()
    readonly property var player: engine.item
    readonly property bool external: !multimedia || !!player?.failed || engine.status === Loader.Error
    readonly property bool playing: !!player?.playing
    readonly property string title: pending?.title || currentTitle
    readonly property bool canImport: soundEnabled && audioFile && !video
    readonly property string status: failure || (pending ? labels.filmDownloading
        : downloaded ? labels.filmDownloaded
        : player?.failed ? labels.chatMediaFallback
        : external && ready ? labels.chatMediaExternal : "")

    // У видеокарточки есть место для кадра. Если делегат исчез или у звуковой
    // записи обнаружилась видеодорожка, та же сессия продолжает работу на панели.
    property Item inlineControl
    readonly property bool videoControl: inlineControl instanceof MessageVideo
    readonly property bool inMessage: !!inlineControl?.visible && inlineControl.path === current
        && (!video || videoControl)
        && (!(pending?.save || downloaded) || fileDialog.name === current)
    readonly property Item videoCard: inMessage && videoControl ? inlineControl : null
    property string current: ""
    property string currentTitle: ""
    property url file
    property var pending: null
    property string failure: ""

    objectName: "chatMedia"
    visible: !inMessage && (!!current || !!pending || !!failure || saved.running)
    implicitHeight: contentHeight + 2 * Skin.space.sm
    color: Skin.colors.panel
    radius: Skin.radius.card
    border.color: Skin.colors.line

    /**
     * Ссылки приходят из ограниченной разметки клиента. Декодируем только
     * внутреннее представление пути, которое сформировала разметка Qt.
     */
    function open(link) {
        const match = /^grigdesk-media:(play|save):(.+)$/.exec(link)
        if (!available || !match) {
            return
        }
        const name = decodeURIComponent(match[2])
        if (match[1] === "save") {
            choose(name)
        } else {
            play(name)
        }
    }

    /**
     * Повторное нажатие на выбранную запись меняет состояние воспроизведения.
     * Для вложения показываем исходное имя, а в запросе оставляем его идентификатор.
     */
    function play(name, label = "", control = null) {
        if (!available || !name) {
            return
        }
        if (current === name && ready) {
            inlineControl = control
            toggle()
            return
        }
        reset()
        current = name
        currentTitle = label || name.split("/").pop()
        inlineControl = control
        transfer(name, "")
    }

    /**
     * Путь назначения выбирает человек. В диалог подставляется только имя файла,
     * без каталогов сервера и без интерпретации специальных символов в URL.
     */
    function choose(name, label = "") {
        if (!available || !name) {
            return
        }
        fileDialog.name = name
        fileDialog.displayName = (label || name).split("/").pop()
        const folder = StandardPaths.writableLocation(StandardPaths.DownloadLocation)
        fileDialog.selectedFile = folder + "/" + encodeURIComponent(fileDialog.displayName)
        fileDialog.open()
    }

    /**
     * Отсутствие назначения означает временную копию для плеера. При отказе
     * системного диалога этот метод не вызывается, загрузка не начинается.
     */
    function transfer(name, destination) {
        if (!port || !chatId || pending || !name) {
            return
        }
        failure = ""
        saved.stop()
        if (reader.fetchChatMedia(chatId, name, destination)) {
            const save = !!destination.toString()
            pending = {
                title: save ? fileDialog.displayName : currentTitle,
                save
            }
        } else {
            failure = labels.incompleteDownload
        }
    }

    /**
     * При отсутствии декодера оставляем явную команду для системного плеера.
     * Адрес проверенной временной копии знает только загрузчик.
     */
    function toggle() {
        if (ready && external) {
            failure = reader.playChatMedia() ? "" : labels.chatMediaNoPlayer
        } else if (player) {
            player.play(!player.playing)
        }
    }

    /**
     * По смене чата или машины закрываем плеер до удаления его временного файла.
     * Показанный диалог тоже теряет право начать сохранение в другом разговоре.
     */
    function reset(cancel = true) {
        if (fullScreen.visible) {
            fullScreen.close()
        }
        if (fileDialog.visible) {
            fileDialog.close()
        }
        fileDialog.name = ""
        fileDialog.displayName = ""
        saved.stop()
        failure = ""
        file = ""
        currentTitle = ""
        audioFile = false
        inlineControl = null
        if (pending || current) {
            pending = null
            current = ""
            if (cancel) {
                reader.reset()
            }
        }
    }

    /**
     * Сохраняем тот же плеер и его позицию при переносе в полноэкранный слой.
     * Модальное окно блокирует кнопки и клавиши ленты до выхода из просмотра.
     */
    function expand() {
        if (expanded) {
            fullScreen.close()
        } else if (video) {
            fullScreen.open()
        }
    }

    onChatIdChanged: reset()
    onPortChanged: reset()
    onVideoChanged: {
        if (!video && expanded) {
            fullScreen.close()
        }
    }
    Component.onDestruction: reset()

    FileDialog {
        id: fileDialog
        property string name: ""
        property string displayName: ""
        readonly property string suffix: name.split(".").pop().toLowerCase()
        title: media.labels.chatMediaSaveAs
        fileMode: FileDialog.SaveFile
        defaultSuffix: suffix
        nameFilters: name ? [suffix.toUpperCase() + " (*." + suffix + " *." + suffix.toUpperCase() + ")"] : []
        onAccepted: {
            if (name && selectedFile.toString()) {
                media.transfer(name, selectedFile)
            }
        }
    }
    Timer {
        id: saved
        interval: 3000
    }
    Connections {
        target: media.reader
        function onInvalidated() {
            media.reset(false)
        }
        function onReceived(page) {
            const job = media.pending
            if (!job) {
                return
            }
            media.pending = null
            if (page.error) {
                const reason = page.error
                media.failure = reason === "invalid" ? media.labels.chatMediaInvalid
                    : reason === "expired" ? media.labels.chatMediaMissing
                    : media.labels[reason] || media.labels.chatMediaMissing
            } else if (job.save) {
                saved.restart()
            } else if (page.mediaUrl) {
                media.audioFile = !!page.soundSource
                media.file = page.mediaUrl
                if (!media.multimedia) {
                    media.toggle()
                }
            } else {
                media.failure = media.labels.chatMediaMissing
            }
        }
    }

    Popup {
        id: fullScreen
        readonly property var host: media.Window.window
        property int previous: Window.Hidden
        property bool leaving: false

        parent: Overlay.overlay
        width: parent?.width || 0
        height: parent?.height || 0
        padding: 0
        focus: true
        modal: true
        dim: false
        closePolicy: Popup.CloseOnEscape
        background: PopupSurface {
            radius: 0
            border.width: 0
            color: Skin.colors.panel
        }
        contentItem: Item {
            id: stage
            objectName: "chatVideoScreen"
            focus: true
            Keys.onSpacePressed: media.toggle()
            Keys.onLeftPressed: media.player?.seek(media.player.position - 10000)
            Keys.onRightPressed: media.player?.seek(media.player.position + 10000)
        }
        onAboutToShow: {
            leaving = false
            previous = host.visibility
            if (previous !== Window.FullScreen) {
                host.showFullScreen()
            }
        }
        // Переносим VideoOutput назад до отключения слоя от окна. Иначе OpenGL
        // теряет текстуру и на паузе не получит нового кадра для её восстановления.
        onAboutToHide: leaving = true
        onClosed: {
            if (host?.visibility === Window.FullScreen && previous !== Window.FullScreen) {
                host.visibility = previous
            }
        }
    }

    ColumnLayout {
        parent: media.expanded ? stage : media.videoCard || media
        anchors.fill: parent
        anchors.margins: media.expanded || media.videoCard ? 0 : Skin.space.sm
        spacing: Skin.space.sm

        Rectangle {
            objectName: "chatVideoFrame"
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 0
            visible: media.video
            color: "black"
            clip: true

            Loader {
                id: engine
                anchors.fill: parent
                active: media.ready && media.multimedia
                source: "../../components/MediaSurface.qml"
                onLoaded: {
                    item.checkFirstFrame = true
                    item.open(media.file.toString(), 0, true)
                }
            }
            TapHandler {
                onTapped: media.toggle()
            }
        }
        ChatMediaControls {
            id: controls
            Layout.fillWidth: true
            Layout.margins: media.expanded ? Skin.space.sm : 0
            session: media
        }
    }
}
