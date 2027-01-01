pragma ComponentBehavior: Bound
import QtCore
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Dialogs
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

/**
 * Явно выданные агентом файлы под ответом. После проверки метаданных
 * загружаем превью картинок, остальные файлы читаем по нажатию.
 * Ссылка в тексте остаётся кликабельной и ведёт к той же карточке.
 */
Column {
    id: results
    objectName: "chatResults-" + rowIndex
    required property var desk
    required property var links
    required property var bodyParts
    required property int rowIndex
    required property string chatId
    readonly property var labels: desk.labels
    readonly property var media: desk.media
    readonly property int port: desk.port
    readonly property bool connected: desk.connected
    property var own: null
    property var fileReader: null
    property var metaCache: ({})
    property var metaQueue: []
    property string metaPending: ""
    property var contentQueue: []
    property string contentPending: ""
    property bool contentCopy: false
    property string copiedPath: ""
    property var download: null
    property string syncKey: ""
    readonly property alias picker: dialog
    property ListModel model: ListModel {
        id: cards
    }
    readonly property var previews: imagePreviews()
    spacing: Skin.space.sm

    /**
     * Если ответ уже показывает картинку, отдельной ссылке для скачивания
     * достаточно кнопок. Первые четыре места автозагрузки делим с телом ответа.
     */
    function imagePreviews() {
        if (!cards.count) {
            return {}
        }

        const embedded = []
        for (const part of bodyParts) {
            if (part.kind !== "image") {
                continue
            }
            try {
                embedded.push(decodeURIComponent(part.path.replace(/^file:(?:\/\/)?(?=\/)/i, "")))
            } catch (error) {
                embedded.push(part.path)
            }
        }

        const previews = {}
        let count = embedded.length
        for (let i = 0; i < cards.count; ++i) {
            const file = cards.get(i)
            if (!file.available || file.kind !== "image" || embedded.includes(file.path)) {
                continue
            }
            // Путь карточки уже декодирован. Провайдер читает его как ссылку Markdown.
            previews[i] = {
                path: file.path.replace(/[%?#]/g, encodeURIComponent),
                alt: "",
                deferred: count >= 4
            }
            ++count
        }
        return previews
    }

    /**
     * Список ссылок из модели Pages приходит как ListModel или массив.
     * Оба представления превращаем в обычный массив без потери порядка.
     */
    function linkItems() {
        const source = results.links
        if (!source) {
            return []
        }
        if (typeof source.count === "number" && typeof source.get === "function") {
            const list = []
            for (let i = 0; i < source.count; ++i) {
                list.push(source.get(i))
            }
            return list
        }
        return Array.from(source)
    }

    /**
     * Повторный вызов с тем же набором путей не пересоздаёт карточки:
     * обновление реплики сохраняет раскрытие и загруженный текст.
     */
    function sync(force = false) {
        if (!own) {
            return
        }
        const items = linkItems()
        const key = results.chatId + ":" + results.port + ":"
            + items.map(item => item?.path || "").join("\n")
        if (!force && key === results.syncKey) {
            return
        }
        results.syncKey = key
        results.metaQueue = []
        results.contentQueue = []
        results.contentPending = ""
        results.metaPending = ""
        own.reset()
        fileReader?.reset()
        cards.clear()
        const paths = []
        const seen = {}
        for (const item of items) {
            const path = item?.path || ""
            if (!path || seen[path]) {
                continue
            }
            seen[path] = true
            const cached = results.metaCache[path]
            cards.append({
                path: path,
                label: item?.label || "",
                name: cached?.name || item?.name || path.split("/").pop(),
                kind: cached?.kind || item?.kind || "",
                size: cached?.size || 0,
                sizeKnown: !!cached?.sizeKnown,
                loading: !cached,
                available: !!cached?.available,
                error: cached?.error || "",
                expanded: false,
                content: "",
                contentLoading: false,
                contentError: "",
                contentLoaded: false,
                downloading: false,
                downloadError: "",
                saved: false
            })
            if (!cached) {
                paths.push(path)
            }
        }
        if (paths.length) {
            results.metaQueue.push(paths)
            results.pump()
        }
    }

    function listOf(value) {
        if (!value) {
            return []
        }
        if (Array.isArray(value)) {
            return value
        }
        if (typeof value.count === "number" && typeof value.get === "function") {
            const items = []
            for (let i = 0; i < value.count; ++i) {
                items.push(value.get(i))
            }
            return items
        }
        try {
            return Array.from(value)
        } catch (error) {
            return []
        }
    }

    function indexOfPath(path) {
        for (let i = 0; i < cards.count; ++i) {
            if (cards.get(i).path === path) {
                return i
            }
        }
        return -1
    }

    /**
     * Метаданные и текст идут через одного читателя. Один запрос в полёте
     * позволяет установить назначение даже у ответа, содержащего только ошибку.
     */
    function pump() {
        if (!results.connected || results.metaPending || results.contentPending) {
            return
        }

        if (results.metaQueue.length) {
            const batch = results.metaQueue.shift()
            results.metaPending = batch.join("\n")
            results.own.fetch({
                module: "chats",
                kind: "results",
                chatId: results.chatId,
                paths: batch
            })
        } else if (results.contentQueue.length) {
            const job = results.contentQueue.shift()
            results.contentPending = job.path
            results.contentCopy = job.copy
            results.own.fetch({
                module: "chats",
                kind: "resultText",
                chatId: results.chatId,
                path: job.path,
                index: job.index
            })
        }
    }

    function metaReceived(page) {
        if (page.chatId && page.chatId !== results.chatId) {
            return
        }
        const requested = results.metaPending ? results.metaPending.split("\n") : []
        results.metaPending = ""
        const found = {}
        const items = results.listOf(page.results)
        if (!page.error && items.length) {
            for (const item of items) {
                found[item.path] = item
                results.metaCache[item.path] = item
            }
        }
        for (const path of requested) {
            const index = results.indexOfPath(path)
            if (index < 0) {
                continue
            }
            const item = found[path]
            if (item) {
                cards.setProperty(index, "loading", false)
                cards.setProperty(index, "name", item.name || cards.get(index).name)
                cards.setProperty(index, "kind", item.kind || cards.get(index).kind)
                cards.setProperty(index, "size", item.size || 0)
                cards.setProperty(index, "sizeKnown", !!item.sizeKnown)
                cards.setProperty(index, "available", !!item.available)
                cards.setProperty(index, "error", item.error || "")
            } else {
                cards.setProperty(index, "loading", false)
                cards.setProperty(index, "available", false)
                cards.setProperty(index, "error", page.error === "offline" ? "offline" : "unavailable")
            }
        }
        results.pump()
    }

    function isText(kind) {
        return kind === "markdown" || kind === "text"
    }

    function isMedia(kind) {
        return kind === "audio" || kind === "video"
    }

    function kindLabel(kind) {
        switch (kind) {
        case "markdown":
            return labels.chatResultMarkdown
        case "text":
            return labels.chatResultText
        case "pdf":
            return labels.chatResultPDF
        case "docx":
            return labels.chatResultDocx
        case "xlsx":
            return labels.chatResultXlsx
        case "csv":
            return labels.chatResultCsv
        case "json":
            return labels.chatResultJson
        case "zip":
            return labels.chatResultZip
        case "image":
            return labels.chatResultImage
        case "audio":
            return labels.chatResultAudio
        case "video":
            return labels.chatResultVideo
        default:
            return labels.chatResultFile
        }
    }

    function kindIcon(kind) {
        switch (kind) {
        case "image":
            return "image"
        case "audio":
            return "volume"
        case "video":
            return "video"
        case "csv":
        case "xlsx":
            return "tableGrid"
        case "zip":
            return "archive"
        default:
            return "file"
        }
    }

    function sizeText(size) {
        if (size < 1024) {
            return size + " " + labels.chatResultBytes
        }
        const kb = size / 1024
        if (kb < 1024) {
            return (kb >= 10 ? Math.round(kb) : Math.round(kb * 10) / 10) + " " + labels.chatResultKB
        }
        const mb = kb / 1024
        if (mb < 1024) {
            return (mb >= 10 ? Math.round(mb) : Math.round(mb * 10) / 10) + " " + labels.chatResultMB
        }
        return (Math.round(mb / 1024 * 10) / 10) + " " + labels.chatResultGB
    }

    function errorText(code) {
        if (code === "offline") {
            return labels.chatResultError
        }
        if (code === "too_large" || code === "largeFile") {
            return labels.chatResultTooLarge
        }
        if (code === "unsupported") {
            return labels.chatResultUnsupported
        }
        if (code === "access") {
            return labels.chatResultAccess
        }
        return labels.chatResultUnavailable
    }

    /**
     * Открывает карточку из кликабельной ссылки в тексте ответа.
     * Записи открываем в той же очереди, что и ссылки «Смотреть» и «Прослушать».
     */
    function openPath(path) {
        const index = results.indexOfPath(path)
        if (index < 0) {
            return
        }
        const card = cards.get(index)
        if (!card.available) {
            return
        }
        if (results.isText(card.kind)) {
            results.openCard(index)
        } else if (results.isMedia(card.kind)) {
            results.media.play(card.path, card.name)
        } else {
            results.chooseDownload(index)
        }
    }

    function openCard(index) {
        if (index < 0 || index >= cards.count) {
            return
        }
        const card = cards.get(index)
        if (!card.available) {
            return
        }
        if (card.contentLoaded) {
            cards.setProperty(index, "expanded", !card.expanded)
            return
        }
        cards.setProperty(index, "contentError", "")
        cards.setProperty(index, "contentLoading", true)
        cards.setProperty(index, "expanded", true)
        results.contentQueue.push({index: index, path: card.path, copy: false})
        results.pump()
    }

    function copyContent(index) {
        if (index < 0 || index >= cards.count) {
            return
        }
        const card = cards.get(index)
        if (!card.available) {
            return
        }
        if (card.contentLoaded) {
            results.own.copy(card.content)
            results.copiedPath = card.path
            copyTimer.restart()
            return
        }
        cards.setProperty(index, "contentError", "")
        cards.setProperty(index, "contentLoading", true)
        results.contentQueue.push({index: index, path: card.path, copy: true})
        results.pump()
    }

    function contentReceived(page) {
        const path = results.contentPending
        if (!path || (page.chatId && page.chatId !== results.chatId)) {
            return
        }
        results.contentPending = ""
        const index = results.indexOfPath(path)
        if (index >= 0) {
            if (page.error) {
                cards.setProperty(index, "contentLoading", false)
                if (page.error === "unavailable" || page.error === "expired") {
                    cards.setProperty(index, "available", false)
                    cards.setProperty(index, "error", "unavailable")
                    cards.setProperty(index, "expanded", false)
                } else {
                    cards.setProperty(index, "contentError", page.error)
                    cards.setProperty(index, "expanded", true)
                }
            } else if (page.result) {
                cards.setProperty(index, "content", page.result.content || "")
                cards.setProperty(index, "contentLoaded", true)
                cards.setProperty(index, "contentLoading", false)
                cards.setProperty(index, "kind", page.result.kind || cards.get(index).kind)
                if (results.contentCopy) {
                    results.own.copy(page.result.content || "")
                    results.copiedPath = path
                    copyTimer.restart()
                } else {
                    cards.setProperty(index, "expanded", true)
                }
            }
        }
        results.contentCopy = false
        results.pump()
    }

    function chooseDownload(index) {
        if (index < 0 || index >= cards.count) {
            return
        }
        const card = cards.get(index)
        if (!card.available || card.downloading) {
            return
        }
        dialog.index = index
        dialog.name = card.name
        dialog.displayName = card.name
        dialog.path = card.path
        const folder = StandardPaths.writableLocation(StandardPaths.DownloadLocation)
        dialog.selectedFile = folder + "/" + encodeURIComponent(card.name)
        dialog.open()
    }

    function startDownload(index, path, destination, name) {
        const card = cards.get(index)
        if (!card || !card.available || card.downloading) {
            return
        }
        cards.setProperty(index, "downloadError", "")
        cards.setProperty(index, "saved", false)
        cards.setProperty(index, "downloading", true)
        if (!results.fileReader.fetchChatResult(results.chatId, path, name, destination)) {
            cards.setProperty(index, "downloading", false)
            cards.setProperty(index, "downloadError", "download")
            return
        }
        results.download = {index: index, path: path}
    }

    function downloadReceived(page) {
        const job = results.download
        results.download = null
        if (!job) {
            return
        }
        const index = results.indexOfPath(job.path)
        if (index < 0) {
            return
        }
        cards.setProperty(index, "downloading", false)
        if (!page.error) {
            cards.setProperty(index, "saved", true)
            return
        }
        if (page.error === "expired" || page.error === "access") {
            cards.setProperty(index, "available", false)
            cards.setProperty(index, "error", page.error === "expired" ? "unavailable" : "access")
        } else {
            cards.setProperty(index, "downloadError", page.error)
        }
    }

    Component.onCompleted: {
        own = desk.readers.chatResults.independent(results)
        fileReader = desk.readers.chatResultFile.independent(results)
        results.sync(true)
    }
    onLinksChanged: results.sync()
    onChatIdChanged: {
        results.metaCache = ({})
        results.sync()
    }
    onPortChanged: {
        results.metaCache = ({})
        results.sync(true)
    }
    onConnectedChanged: {
        if (results.connected) {
            results.metaQueue = results.metaQueue.filter(batch => batch.length > 0)
            results.pump()
        }
    }

    Timer {
        id: copyTimer
        interval: Skin.motion.copied
        onTriggered: results.copiedPath = ""
    }

    Connections {
        target: results.own
        function onReceived(page) {
            if (results.contentPending) {
                results.contentReceived(page)
            } else {
                results.metaReceived(page)
            }
        }
    }
    Connections {
        target: results.fileReader
        function onReceived(page) {
            results.downloadReceived(page)
        }
    }

    FileDialog {
        id: dialog
        property int index: -1
        property string name: ""
        property string displayName: ""
        property string path: ""
        readonly property string suffix: name.split(".").pop().toLowerCase()
        objectName: "chatResultSaveDialog"
        title: results.labels.chatMediaSaveAs
        fileMode: FileDialog.SaveFile
        defaultSuffix: suffix
        nameFilters: name ? [suffix.toUpperCase() + " (*." + suffix + " *." + suffix.toUpperCase() + ")"] : []
        onAccepted: {
            if (dialog.index >= 0 && dialog.path && selectedFile.toString()) {
                results.startDownload(dialog.index, dialog.path, selectedFile, dialog.name)
            }
        }
    }

    Repeater {
        model: cards
        // Переносим видеовыход до отсоединения карточки от окна. Иначе OpenGL
        // освобождает текстуру, а на паузе новый кадр от декодера не поступит.
        onItemRemoved: (index, item) => {
            if (item?.control && results.media?.videoCard === item.control) {
                results.media.inlineControl = null
            }
        }
        delegate: Rectangle {
            id: card
            required property int index
            required property string path
            required property string name
            required property string kind
            required property double size
            required property bool sizeKnown
            required property bool loading
            required property bool available
            required property string error
            required property bool expanded
            required property string content
            required property bool contentLoading
            required property string contentError
            required property bool contentLoaded
            required property bool downloading
            required property string downloadError
            required property bool saved
            readonly property alias control: playback.item
            readonly property bool textFile: results.isText(kind)
            readonly property int natural: contents.implicitWidth

            objectName: "chatResult-" + results.rowIndex + "-" + index
            width: results.width
            height: contents.implicitHeight + 2 * Skin.space.sm
            radius: Skin.radius.md
            border.color: Skin.colors.line
            color: Skin.colors.side

            ColumnLayout {
                id: contents
                anchors.centerIn: parent
                width: Math.max(0, parent.width - 2 * Skin.space.lg)
                spacing: Skin.space.xs

                RowLayout {
                    Layout.fillWidth: true
                    spacing: Skin.space.md
                    Glyph {
                        name: results.kindIcon(card.kind)
                        ink: Skin.colors.accent
                        size: Skin.sizes.iconSmall
                    }
                    ColumnLayout {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        spacing: 0
                        Caption {
                            Layout.fillWidth: true
                            Layout.minimumWidth: 0
                            text: card.name
                            color: Skin.colors.ink
                            font.weight: Skin.text.strong
                            wrapMode: Text.Wrap
                            elide: Text.ElideNone
                            ToolTip.visible: nameHover.hovered && !!card.path
                            ToolTip.text: Format.tooltip(card.path)
                            HoverHandler {
                                id: nameHover
                            }
                        }
                        Caption {
                            text: results.kindLabel(card.kind)
                            color: Skin.colors.muted
                            font.pixelSize: Skin.text.caption
                        }
                    }
                    Caption {
                        visible: card.sizeKnown
                        text: results.sizeText(card.size)
                        color: Skin.colors.muted
                        font.pixelSize: Skin.text.caption
                    }
                }

                Caption {
                    visible: card.loading
                    text: results.labels.chatResultChecking
                    color: Skin.colors.muted
                    font.pixelSize: Skin.text.caption
                }
                Loader {
                    id: playback
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    active: card.available && results.isMedia(card.kind)
                    visible: active
                    sourceComponent: card.kind === "video" ? videoPlayer : audioPlayer
                    Component {
                        id: videoPlayer
                        MessageVideo {
                            media: results.media
                            path: card.path
                            name: card.name
                            toggleName: "chatResultPlay-" + results.rowIndex + "-" + card.index
                            trackName: "chatResultSeek-" + results.rowIndex + "-" + card.index
                        }
                    }
                    Component {
                        id: audioPlayer
                        MessageAudio {
                            media: results.media
                            path: card.path
                            name: card.name
                            toggleName: "chatResultPlay-" + results.rowIndex + "-" + card.index
                            trackName: "chatResultSeek-" + results.rowIndex + "-" + card.index
                        }
                    }
                }
                Loader {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    active: !!results.previews[card.index]
                    visible: active
                    sourceComponent: MessageImage {
                        desk: results.desk
                        part: results.previews[card.index] || {path: ""}
                    }
                }
                Caption {
                    Layout.fillWidth: true
                    visible: !card.loading && !card.available
                    text: results.errorText(card.error)
                    color: card.error === "offline" ? Skin.colors.pending : Skin.colors.warn
                    font.pixelSize: Skin.text.caption
                    wrapMode: Text.Wrap
                }
                Flow {
                    Layout.fillWidth: true
                    visible: card.available
                    spacing: Skin.space.sm
                    DeskButton {
                        objectName: "chatResultOpen-" + results.rowIndex + "-" + card.index
                        visible: card.textFile
                        flatStyle: true
                        symbol: card.expanded ? "collapse" : "expand"
                        text: card.expanded ? results.labels.chatResultClose : results.labels.chatResultOpen
                        font.pixelSize: Skin.text.caption
                        onClicked: results.openCard(card.index)
                    }
                    DeskButton {
                        objectName: "chatResultDownload-" + results.rowIndex + "-" + card.index
                        readonly property bool current: results.isMedia(card.kind)
                            && results.media.current === card.path
                        flatStyle: true
                        symbol: "download"
                        text: results.labels.chatMediaSave
                        font.pixelSize: Skin.text.caption
                        enabled: !card.downloading && (!current || results.media.available)
                        onClicked: current && results.media.ready ? results.media.choose(card.path, card.name)
                            : results.chooseDownload(card.index)
                    }
                    DeskButton {
                        objectName: "chatResultCopyContent-" + results.rowIndex + "-" + card.index
                        visible: card.textFile
                        flatStyle: true
                        symbol: "copy"
                        text: results.labels.chatResultCopyContent
                        font.pixelSize: Skin.text.caption
                        onClicked: results.copyContent(card.index)
                    }
                    DeskButton {
                        objectName: "chatResultCopyPath-" + results.rowIndex + "-" + card.index
                        flatStyle: true
                        symbol: "clip"
                        text: results.labels.chatResultCopyPath
                        font.pixelSize: Skin.text.caption
                        onClicked: {
                            results.own.copy(card.path)
                            results.copiedPath = card.path
                            copyTimer.restart()
                        }
                    }
                }
                Caption {
                    visible: results.copiedPath === card.path
                    text: results.labels.copied
                    color: Skin.colors.ok
                    font.pixelSize: Skin.text.caption
                }
                Caption {
                    visible: card.downloading
                    text: results.labels.chatResultDownloading
                    color: Skin.colors.muted
                    font.pixelSize: Skin.text.caption
                }
                Caption {
                    Layout.fillWidth: true
                    visible: card.saved
                    text: results.labels.chatResultSaved
                    color: Skin.colors.ok
                    font.pixelSize: Skin.text.caption
                    wrapMode: Text.Wrap
                }
                Caption {
                    Layout.fillWidth: true
                    visible: !!card.downloadError
                    text: card.downloadError === "largeFile" ? results.errorText(card.downloadError)
                        : results.labels.chatResultDownloadFailed
                    color: Skin.colors.warn
                    font.pixelSize: Skin.text.caption
                    wrapMode: Text.Wrap
                }
                Caption {
                    Layout.fillWidth: true
                    visible: card.contentLoading
                    text: results.labels.loading
                    color: Skin.colors.muted
                    font.pixelSize: Skin.text.caption
                }
                Caption {
                    Layout.fillWidth: true
                    visible: !!card.contentError
                    text: results.errorText(card.contentError)
                    color: Skin.colors.warn
                    font.pixelSize: Skin.text.caption
                    wrapMode: Text.Wrap
                }
                Loader {
                    Layout.fillWidth: true
                    active: card.textFile && card.expanded && card.contentLoaded
                    visible: active
                    sourceComponent: Rectangle {
                        width: parent?.width || 0
                        implicitHeight: Math.min(preview.contentHeight, Skin.sizes.chatImage)
                            + 2 * Skin.space.xs
                        color: Skin.colors.base
                        border.color: Skin.colors.line
                        radius: Skin.radius.xs
                        clip: true
                        Flickable {
                            id: flick
                            anchors.fill: parent
                            anchors.margins: Skin.space.xs
                            contentWidth: width
                            contentHeight: preview.contentHeight
                            flickableDirection: Flickable.VerticalFlick
                            boundsBehavior: Flickable.StopAtBounds
                            ScrollBar.vertical: ScrollBar {}
                            MessageText {
                                id: preview
                                objectName: "chatResultPreview-" + results.rowIndex + "-" + card.index
                                desk: results.desk
                                blockLabel: results.labels.chatResultCopyContent
                                width: flick.width - Skin.space.md
                                text: card.content
                                color: Skin.colors.soft
                                font.family: Skin.text.mono
                                font.pixelSize: Skin.text.caption
                            }
                        }
                    }
                }
            }
        }
    }
}
