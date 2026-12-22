pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import GrigDesk.Editor 1.0
import "../../components"
import "../../services"
import "../../theme"

FocusScope {
    id: pane
    required property var session
    required property string path
    readonly property var labels: session.labels
    readonly property alias input: input
    readonly property alias tools: tools
    readonly property alias actions: actions
    readonly property alias finder: finder
    readonly property alias menu: menu
    readonly property alias gutter: gutter
    readonly property bool active: session.files.current === pane
    readonly property bool light: Skin.colors.light
    readonly property bool writable: !!version && !special
    readonly property bool dirty: savedText === null ? tools.modified : differs(tools.revision)
    readonly property int line: locate(false, input.cursorPosition, tools.revision)
    readonly property int column: locate(true, input.cursorPosition, tools.revision)
    readonly property bool compact: width < Skin.limits.editorTabs
    property string version: ""
    property string newline: "\n"
    readonly property var style: session.desk.appearance
    readonly property string indent: style.editorIndent === "tab" ? "\t"
        : style.editorIndent === "2" ? "  " : style.editorIndent === "4" ? "    " : detectedIndent
    property string detectedIndent: "    "
    property string bom: ""
    property string missing: ""
    property bool readOnlyFile: false
    property bool special: false
    property var savedText: null
    property bool loaded: false
    property var external: null
    property var annotations: []
    property var marks: ({})
    property var cursors: []
    clip: true
    objectName: "editor-pane-" + path

    function locate(horizontal, pos, revision) {
        return horizontal ? tools.columnAt(pos) : tools.lineAt(pos)
    }

    /**
     * Восстанавливаем те же BOM и LF/CRLF при записи. Смешанные разделители
     * Qt заменяет при импорте, поэтому такой документ остаётся только для чтения.
     */
    function load(data) {
        const pos = input.cursorPosition
        const original = data.content
        bom = original.startsWith("\ufeff") ? "\ufeff" : ""
        newline = original.includes("\r\n") ? "\r\n" : "\n"
        const text = original.slice(bom.length).replace(/\r\n/g, "\n")
        const leading = text.match(/^(?:\t| {2,8})(?=\S)/m)
        detectedIndent = leading ? leading[0] : "    "
        version = data.version
        readOnlyFile = !!data.readOnly
        loaded = false
        tools.unfold()
        input.text = text
        special = /[\r\u2028\u2029]/.test(text) || value() !== original
        tools.prepare()
        savedText = null
        annotations = []
        cursors = []
        missing = ""
        external = null
        loaded = true
        input.cursorPosition = Math.min(input.length, pos)
    }

    function value() {
        const text = tools.source()
        return bom + (newline === "\n" ? text : text.replace(/\n/g, newline))
    }

    /**
     * Если ответ пришёл во время набора, сохранённый текст оказался между
     * двумя шагами Undo. Сравнение нужно только до следующей обычной записи.
     */
    function differs(revision) {
        return value() !== savedText
    }

    /**
     * Ответ записи меняет известную версию диска. Если человек продолжил
     * печать во время запроса, оставляем его новый текст несохранённым.
     */
    function acknowledge(nextVersion, snapshot) {
        version = nextVersion
        external = null
        missing = ""
        savedText = value() !== snapshot ? snapshot : null
        if (savedText === null) {
            tools.accept()
        }
    }

    function takeFocus() {
        input.forceActiveFocus()
    }

    /**
     * Внешние координаты могут вести внутрь свёрнутого блока. Перед переходом
     * раскрываем текст и отменяем дополнительные диапазоны выделения.
     */
    function go(line, column = 1) {
        tools.unfold()
        cursors = []
        input.cursorPosition = tools.offset(line, column)
        takeFocus()
        Qt.callLater(ensureVisible)
    }

    /**
     * Перемещаем окно только если курсор вышел за край. Прокрутка мышью
     * и чтение файла без ввода не возвращают к прошлому курсору.
     */
    function ensureVisible() {
        if (viewport.width <= 0 || viewport.height <= 0) {
            return
        }

        const rect = input.cursorRectangle
        const margin = Skin.space.lg
        // Между панелями иногда остаётся место только для одной строки.
        // Уменьшаем запас прокрутки, чтобы курсор помещался целиком.
        const vertical = Math.min(margin, Math.max(0, (viewport.height - rect.height) / 2))
        const right = rect.x + margin + rect.width
        const bottom = rect.y + rect.height + vertical
        if (rect.x < viewport.contentX || right > viewport.contentX + viewport.width) {
            viewport.contentX = Math.max(0, rect.x < viewport.contentX
                ? rect.x - margin : right - viewport.width)
        }
        if (rect.y < viewport.contentY || bottom > viewport.contentY + viewport.height) {
            viewport.contentY = Math.max(0, rect.y < viewport.contentY
                ? rect.y - vertical : bottom - viewport.height)
        }
    }

    /**
     * Авторство относится к сохранённым строкам выбранного пути. Игнорируем
     * поздний ответ, когда вкладка уже закрыта или изменена.
     */
    function toggleBlame() {
        if (annotations.length) {
            annotations = []
        } else if (dirty) {
            session.fail("editorPending")
        } else {
            session.request(session.annotate, "blame", {path}, data => {
                if (session.files.get(path) === pane && !dirty) {
                    annotations = data
                }
            })
        }
    }

    /**
     * Закрываем ближайший к вводу режим, не затрагивая сам документ.
     * Если локальных режимов нет, возвратом занимается страница.
     */
    function back() {
        if (actions.items.length) {
            actions.clearMenu()
        } else if (cursors.length) {
            cursors = []
            input.deselect()
        } else if (finder.visible) {
            finder.hide()
        } else if (annotations.length) {
            annotations = []
        } else {
            return false
        }
        return true
    }

    Component.onCompleted: tools.attach(input.textDocument, path, light)
    onLightChanged: {
        if (loaded) {
            tools.attach(input.textDocument, path, light)
        }
    }
    SourceDocument { id: tools }
    Editing {
        id: actions
        pane: pane
    }
    SourceMenu {
        id: menu
        pane: pane
    }
    ColumnLayout {
        anchors.fill: parent
        spacing: 0
        PathBar {
            Layout.fillWidth: true
            pane: pane
        }
        Separator { Layout.fillWidth: true }
        FindBar {
            id: finder
            Layout.fillWidth: true
            pane: pane
        }
        VersionBar {
            Layout.fillWidth: true
            pane: pane
        }
        RowLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            spacing: 0
            Gutter {
                id: gutter
                Layout.fillHeight: true
                pane: pane
                viewport: viewport
            }
            Flickable {
                id: viewport
                objectName: "editor-viewport-" + pane.path
                Layout.fillHeight: true
                Layout.fillWidth: true
                clip: true
                contentWidth: input.width
                contentHeight: input.height
                boundsBehavior: Flickable.StopAtBounds
                acceptedButtons: Qt.NoButton
                ScrollBar.vertical: ScrollBar {}
                ScrollBar.horizontal: ScrollBar {}
                Rectangle {
                    visible: pane.active && pane.style.editorHighlight !== false
                    width: input.width
                    height: input.cursorRectangle.height
                    y: input.cursorRectangle.y
                    color: Qt.alpha(Skin.colors.accent, 0.075)
                }
                Repeater {
                    model: pane.cursors
                    Rectangle {
                        required property var modelData
                        readonly property rect from: input.positionToRectangle(modelData.start)
                        readonly property rect to: input.positionToRectangle(modelData.end)
                        x: from.x
                        y: from.y
                        width: Math.max(Skin.sizes.emphasis, to.x - from.x)
                        height: from.height
                        color: modelData.start === modelData.end ? Skin.colors.accent : Skin.colors.editorLine
                    }
                }
                TextEdit {
                    id: input
                    objectName: "editor-input-" + pane.path
                    width: pane.style.editorWrap ? viewport.width
                        : Math.max(viewport.width, contentWidth + Skin.space.gutter)
                    height: Math.max(viewport.height, contentHeight + Skin.space.section)
                    topPadding: Skin.space.lg
                    leftPadding: Skin.space.lg
                    focus: true
                    readOnly: !pane.writable
                    font.family: pane.style.editorFont || tools.family
                    font.pixelSize: pane.style.editorSize || pane.style.size
                    font.preferShaping: false
                    textFormat: TextEdit.PlainText
                    wrapMode: pane.style.editorWrap ? TextEdit.Wrap : TextEdit.NoWrap
                    selectByMouse: true
                    persistentSelection: true
                    selectionColor: Skin.colors.editorLine
                    selectedTextColor: Skin.colors.ink
                    color: Skin.colors.ink
                    inputMethodHints: Qt.ImhNoPredictiveText | Qt.ImhNoAutoUppercase
                    Accessible.name: pane.path
                    Keys.onPressed: event => actions.key(event)
                    onCursorRectangleChanged: {
                        if (pane.loaded && activeFocus) {
                            // При смене колонок ширина редактора на миг становится нулевой.
                            // Учитываем курсор один раз, когда у текста уже есть видимая область.
                            Qt.callLater(pane.ensureVisible)
                        }
                    }
                    onActiveFocusChanged: {
                        if (activeFocus && pane.loaded && !pane.active) {
                            pane.session.files.activate(pane, 0, 1, false)
                        }
                        if (!activeFocus) {
                            actions.clearMenu()
                            if (pane.session.desk.prefs.editorBlur && pane.loaded && pane.dirty
                                && !pane.external && pane.active && !pane.session.writing) {
                                pane.session.files.save(pane)
                            }
                        }
                    }
                    onTextChanged: {
                        if (pane.loaded && pane.annotations.length) {
                            pane.annotations = []
                        }
                    }
                    TapHandler {
                        acceptedButtons: Qt.RightButton
                        onTapped: point => menu.showAt(point.position)
                    }
                    TapHandler {
                        acceptedModifiers: Qt.ControlModifier
                        onTapped: point => {
                            input.cursorPosition = input.positionAt(point.position.x, point.position.y)
                            actions.navigate(false)
                        }
                    }
                    TapHandler {
                        acceptedButtons: Qt.LeftButton
                        onTapped: {
                            pane.cursors = []
                            actions.clearMenu()
                        }
                        onLongPressed: {
                            if (Skin.touch) {
                                menu.showAt(point.position)
                            }
                        }
                    }
                }
            }
        }
    }
    Suggestions {
        pane: pane
        viewport: viewport
    }
}
