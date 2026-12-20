pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: search
    required property var session
    readonly property var labels: session.labels
    readonly property alias term: field.text
    property bool exact: false
    property bool word: false
    property bool truncated: false
    property string failure: ""
    property var rows: []
    spacing: Skin.space.xs

    /**
     * Явный переход к поиску может принести выделенный текст из файла.
     * Длину ограничиваем до запуска запроса на сервере.
     */
    function begin(text, whole) {
        word = whole
        field.text = text.slice(0, field.maximumLength)
        field.forceActiveFocus()
        field.selectAll()
        prepare()
    }

    /**
     * Без языкового сервера предлагаем явные объявления из поиска.
     * Переходим сразу только к единственному подходящему объявлению.
     */
    function symbol(value, usages) {
        session.surface.showPanel("search")
        exact = true
        begin(value, true)
        delay.stop()
        run(!usages)
    }

    /**
     * Изменение поискового условия немедленно убирает результаты старого запроса.
     * Пауза перед следующим чтением позволяет допечатать слово.
     */
    function prepare() {
        session.search.reset()
        failure = ""
        truncated = false
        rows = []
        delay.restart()
    }

    /**
     * Координаты от сервера языка уже указывают на нужные файлы и столбцы.
     * Автоматический поиск по тексту не должен подменять эти результаты.
     */
    function locations(name, hits) {
        session.surface.showPanel("search")
        field.text = name
        delay.stop()
        session.search.reset()
        failure = ""
        truncated = false
        rows = hits
        view.positionViewAtBeginning()
    }

    /**
     * Резервный поиск распознаёт объявления по началу строки перед именем.
     * Для методов Go учитываем объявление получателя перед именем метода.
     */
    function definition(row) {
        const name = field.text
        const part = row.text.slice(0, row.text.indexOf(name))
        return /\b(function|class|type|enum|trait|struct|interface|def|const|let|var|fn|func)\s+$/.test(part)
            || /\bfunc\s+\([^)]+\)\s+$/.test(part)
    }

    /**
     * Точный столбец приходит с языкового сервера. Для текстового поиска
     * используем первое совпадение в строке с учётом выбранного регистра.
     */
    function open(row) {
        const line = row.line || 0
        const data = row.text || ""
        const index = exact ? data.indexOf(term) : data.toLowerCase().indexOf(term.toLowerCase())
        session.files.open(row.path, line, row.column || Math.max(0, index) + 1)
    }

    /**
     * Строки и имена файлов используют один снимок поискового запроса.
     * Устаревший ответ не должен открыть файл после ввода другого имени.
     */
    function run(preferDefinition = false) {
        delay.stop()
        if (term.length < 2 || !session.ready) {
            return
        }
        session.request(session.search, "search", {search: term, case: exact, word}, data => {
            truncated = data.truncated
            const candidates = preferDefinition ? data.matches.filter(definition) : []
            if (candidates.length === 1 && !truncated) {
                open(candidates[0])
            }
            rows = candidates.length ? candidates : data.files.concat(data.matches)
            view.positionViewAtBeginning()
        }, reason => failure = reason)
    }

    Connections {
        target: search.session
        function onReset() {
            field.clear()
            delay.stop()
            search.rows = []
        }
    }
    Timer {
        id: delay
        interval: 260
        onTriggered: search.run()
    }
    RowLayout {
        Layout.fillWidth: true
        Layout.leftMargin: Skin.space.md
        Layout.rightMargin: Skin.space.md
        Layout.topMargin: Skin.space.md
        spacing: Skin.space.micro
        Search {
            id: field
            objectName: "editor-project-search"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            maximumLength: 200
            clearLabel: search.labels.clear
            placeholderText: search.labels.editorSearchProject
            onTextChanged: search.prepare()
            onAccepted: search.run()
        }
        DeskButton {
            text: "Aa"
            description: search.labels.editorCase
            flatStyle: true
            selected: search.exact
            onClicked: {
                search.exact = !search.exact
                search.prepare()
            }
        }
        DeskButton {
            text: "W"
            description: search.labels.editorWord
            flatStyle: true
            selected: search.word
            onClicked: {
                search.word = !search.word
                search.prepare()
            }
        }
    }
    Caption {
        Layout.fillWidth: true
        Layout.leftMargin: Skin.space.lg
        visible: view.count > 0
        text: search.truncated ? search.labels.editorLimit
            : search.labels.editorResults.replace("{count}", view.count)
        font.pixelSize: Skin.text.caption
        color: Skin.colors.muted
    }
    ListView {
        id: view
        objectName: "editor-results"
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.margins: Skin.space.sm
        clip: true
        model: search.rows
        ScrollBar.vertical: ScrollBar {}
        StateMessage {
            anchors.centerIn: parent
            width: parent.width - Skin.space.lg
            labels: search.labels
            visible: !view.count
            failure: search.failure
            busy: search.session.search.busy || delay.running
            emptyText: search.term.length >= 2 ? labels.noMatch : labels.editorMinimum
        }
        delegate: ItemDelegate {
            id: result
            required property var modelData
            required property int index
            objectName: "editor-result-" + index
            width: view.width
            height: modelData.line ? Skin.sizes.row : Skin.sizes.shortRow
            Accessible.name: modelData.path
            onClicked: search.open(modelData)
            background: ActionSurface { control: result }
            contentItem: ColumnLayout {
                spacing: Skin.space.micro
                RowLayout {
                    Layout.fillWidth: true
                    spacing: Skin.space.md
                    FileBadge { path: result.modelData.path }
                    Caption {
                        Layout.fillWidth: true
                        text: result.modelData.path
                        elide: Text.ElideLeft
                    }
                    Caption {
                        text: result.modelData.line || ""
                        color: Skin.colors.accent
                    }
                }
                Caption {
                    Layout.fillWidth: true
                    visible: !!result.modelData.line
                    text: result.modelData.text?.trim() || ""
                    color: Skin.colors.muted
                    font.pixelSize: Skin.text.caption
                }
            }
        }
    }
}
