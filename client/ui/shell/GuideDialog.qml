pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../components"
import "../services"
import "../theme"

Sheet {
    id: view
    required property var desk
    readonly property var labels: desk.labels
    readonly property var reader: desk.readers.guide
    readonly property string language: desk.language
    readonly property bool compact: width < Skin.limits.split
    readonly property var articles: bundle?.articles || []
    readonly property var article: articles.find(entry => entry.id === selected)
    readonly property bool listing: !compact || showIndex
    readonly property var results: search(query.text)

    property var bundle: null
    property string failure: ""
    property string selected: ""
    property string anchor: ""
    property var previous: []
    property bool showIndex: false

    targetWidth: Skin.sizes.settingsWidth
    targetHeight: Skin.sizes.settingsHeight

    // Читаем статьи только после явного открытия. Очередь справки изолирована
    // от списков и истории чата, поэтому смена языка не прерывает другие операции.
    function show(id, fragment) {
        selected = id || "overview"
        showIndex = false
        previous = []
        anchor = fragment || ""
        open()
        load()
    }

    function load() {
        reader.reset()
        bundle = null
        failure = ""
        reader.fetch({module: "guide", locale: language})
    }

    function normalized(value) {
        return value.toLowerCase().replace(/ё/g, "е")
    }

    // В оглавлении сохраняется порядок редактора. В поиске совпадение в заголовке
    // важнее ключевого слова, а совпадение в тексте имеет наименьший вес.
    function search(input) {
        const words = normalized(input).match(/[a-zа-я0-9]+/g)?.slice(0, 8)
        if (!words?.length) {
            return input.trim() ? [] : articles
        }
        const found = []
        for (const entry of articles) {
            const title = normalized(entry.title)
            const keywords = normalized(entry.keywords.join(" "))
            const body = normalized(entry.markdown)
            let score = 0
            for (const word of words) {
                const weight = (title.includes(word) ? 8 : 0)
                    + (keywords.includes(word) ? 4 : 0) + (body.includes(word) ? 1 : 0)
                if (!weight) {
                    score = 0
                    break
                }
                score += weight
            }
            if (score) {
                found.push({entry, score})
            }
        }
        found.sort((a, b) => b.score - a.score)
        return found.slice(0, 20).map(item => item.entry)
    }

    // Выбор статьи не меняет текст поиска. На телефоне каталог и документ
    // занимают одно пространство, возврат к списку сохраняет текущую статью.
    function choose(id, fragment = "") {
        if (id !== selected || fragment !== anchor) {
            previous = previous.slice(-49).concat([{id: selected, fragment: anchor}])
        }
        selected = id
        anchor = fragment
        showIndex = false
        Qt.callLater(position)
    }

    function back() {
        if (compact && showIndex) {
            showIndex = false
        } else if (previous.length) {
            const address = previous[previous.length - 1]
            previous = previous.slice(0, -1)
            selected = address.id
            anchor = address.fragment
            Qt.callLater(position)
        } else {
            close()
        }
    }

    // Внутренние ссылки разрешаются строго по присланному каталогу. Произвольный
    // путь, схема приложения или Markdown со ссылкой на диск ничего не открывают.
    function follow(href) {
        const [file, fragment] = href.split("#")
        const target = file ? articles.find(entry => entry.file === file) : article
        if (target) {
            choose(target.id, fragment || "")
        } else if (href.startsWith("https://")) {
            reader.openWebLink(href)
        }
    }

    // Якорь соответствует заголовку Markdown. При неверном адресе сохраняем
    // доступ к началу статьи и не подставляем содержимое ссылки в выражение.
    function position() {
        scroll.contentY = 0
        scroll.contentX = 0
        body.forceActiveFocus()
        if (!anchor || !article) {
            return
        }
        let wanted
        try {
            wanted = decodeURIComponent(anchor)
        } catch (error) {
            return
        }

        // Внутри QTextDocument границы абзацев и мягкие переносы могут
        // оставаться разделителями Unicode. Все три занимают один символ.
        const lines = body.getText(0, body.length).split(/[\n\u2029\u2028]/)
        let offset = 0
        for (const line of lines) {
            const key = line.toLowerCase().replace(/[^a-zа-яё0-9]+/g, "-").replace(/^-|-$/g, "")
            if (key === wanted) {
                scroll.contentY = Math.max(0, Math.min(body.positionToRectangle(offset).y,
                    scroll.contentHeight - scroll.height))
                break
            }
            offset += line.length + 1
        }
    }

    onLanguageChanged: {
        if (visible) {
            load()
        }
    }
    onClosed: {
        reader.reset()
        bundle = null
        query.clear()
        previous = []
    }

    Connections {
        target: view.reader
        function onReceived(page) {
            if (!view.visible) {
                return
            }
            view.failure = page.error || ""
            if (!page.error) {
                view.bundle = page.rows
                Qt.callLater(view.position)
            }
        }
    }

    Shortcut {
        sequences: Commands.back
        enabled: view.visible
        onActivated: view.back()
    }

    contentItem: ColumnLayout {
        spacing: Skin.space.lg

        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.md

            DeskButton {
                objectName: "guideBack"
                visible: view.previous.length > 0 && (!view.compact || !view.listing)
                flatStyle: true
                description: view.labels.guideBack
                symbol: "back"
                onClicked: view.back()
            }
            DeskButton {
                objectName: "guideContents"
                visible: view.compact && !!view.bundle
                flatStyle: true
                symbol: "menu"
                selected: view.showIndex
                description: view.labels.guideContents
                onClicked: view.showIndex = !view.showIndex
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: view.labels.guideTitle
                font.pixelSize: Skin.text.panelTitle
                font.weight: Skin.text.strong
            }
            Caption {
                visible: !view.compact && !!view.bundle?.version
                text: view.labels.guideVersion.replace("{version}", view.bundle?.version || "")
                color: Skin.colors.muted
            }
            DeskButton {
                objectName: "guideClose"
                flatStyle: true
                description: view.labels.close
                symbol: "close"
                onClicked: view.close()
            }
        }

        Caption {
            visible: !!view.bundle && view.bundle.locale !== view.language
            Layout.fillWidth: true
            wrapMode: Text.Wrap
            text: view.labels.guideRussianContent
            color: Skin.colors.muted
        }
        Caption {
            Layout.fillWidth: true
            Layout.fillHeight: true
            visible: !view.bundle
            wrapMode: Text.Wrap
            horizontalAlignment: Text.AlignHCenter
            text: !view.failure ? view.labels.loading : view.failure === "guideUpgrade"
                ? view.labels.guideUpgrade : view.labels.guideUnavailable
        }
        DeskButton {
            visible: !!view.failure
            Layout.alignment: Qt.AlignHCenter
            text: view.labels.retry
            onClicked: view.load()
        }

        RowLayout {
            visible: !!view.bundle
            Layout.fillWidth: true
            Layout.fillHeight: true
            spacing: Skin.space.xl

            ColumnLayout {
                visible: view.listing
                Layout.fillHeight: true
                Layout.fillWidth: view.compact
                Layout.preferredWidth: Skin.sizes.settingsMenu
                spacing: Skin.space.md

                Search {
                    id: query
                    objectName: "guideSearch"
                    Layout.fillWidth: true
                    fullHint: view.labels.guideSearch
                    clearLabel: view.labels.clear
                    onAccepted: {
                        if (view.results.length) {
                            view.choose(view.results[0].id)
                        }
                    }
                }
                Caption {
                    visible: !view.results.length
                    text: view.labels.guideNoResults
                    color: Skin.colors.muted
                }
                ListView {
                    id: catalog
                    objectName: "guideList"
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    clip: true
                    boundsBehavior: Flickable.StopAtBounds
                    model: view.results
                    spacing: Skin.space.micro
                    ScrollBar.vertical: ScrollBar {}

                    delegate: Column {
                        id: row
                        required property var modelData
                        required property int index
                        width: catalog.width - Skin.space.md
                        Caption {
                            visible: !query.text.trim() && (row.index === 0
                                || row.modelData.section !== view.results[row.index - 1]?.section)
                            topPadding: Skin.space.lg
                            bottomPadding: Skin.space.sm
                            color: Skin.colors.muted
                            width: parent.width
                            text: row.modelData.section
                            font.weight: Skin.text.strong
                        }
                        DeskButton {
                            width: parent.width
                            objectName: "guide-" + row.modelData.id
                            text: row.modelData.title
                            flatStyle: true
                            alignLeft: true
                            selected: row.modelData.id === view.selected
                            onClicked: view.choose(row.modelData.id)
                        }
                    }
                }
            }

            Separator {
                visible: !view.compact
                vertical: true
                Layout.fillHeight: true
            }
            Flickable {
                id: scroll
                objectName: "guideViewport"
                visible: !view.compact || !view.listing
                Layout.fillWidth: true
                Layout.fillHeight: true
                Layout.minimumWidth: 0
                clip: true
                boundsBehavior: Flickable.StopAtBounds
                contentHeight: body.height
                contentWidth: Math.max(width, body.contentWidth + Skin.space.lg)
                ScrollBar.vertical: ScrollBar {}
                ScrollBar.horizontal: ScrollBar {}

                TextEdit {
                    id: body
                    objectName: "guideArticle"
                    width: Math.max(0, scroll.width - Skin.space.lg)
                    readOnly: true
                    selectByMouse: true
                    wrapMode: TextEdit.Wrap
                    textFormat: TextEdit.RichText
                    font.pixelSize: Skin.text.label
                    font.family: Skin.text.family
                    color: Skin.colors.ink
                    selectionColor: Skin.colors.accent
                    selectedTextColor: Skin.colors.accentInk
                    text: view.article
                        ? view.reader.markdown(view.article.markdown, Skin.text.label, Skin.colors.accent)
                        : view.labels.guideArticleMissing
                    onLinkActivated: link => view.follow(link)

                    HoverHandler {
                        cursorShape: body.hoveredLink ? Qt.PointingHandCursor : Qt.IBeamCursor
                    }
                }
            }
        }
    }
}
