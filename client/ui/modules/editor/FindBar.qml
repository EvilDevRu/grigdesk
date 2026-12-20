import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: bar
    required property var pane
    readonly property var labels: pane.labels
    readonly property var input: pane.input
    property string mode: ""
    property string feedback: ""
    property bool exact: false
    property bool regex: false
    property var match: null
    visible: !!mode
    color: Skin.colors.panel
    implicitHeight: body.implicitHeight + Skin.space.md * 2

    /**
     * Поиск берёт однострочное выделение или предыдущий запрос. Переход
     * к строке временно использует то же поле, сохраняя поисковую строку.
     */
    function show(kind) {
        mode = kind
        feedback = ""
        match = null
        if (mode === "line") {
            term.text = String(pane.line)
        } else if (input.selectedText && !input.selectedText.includes("\n")) {
            term.text = input.selectedText.slice(0, term.maximumLength)
        } else {
            term.text = term.last
        }
        term.forceActiveFocus()
        term.selectAll()
    }

    function hide() {
        mode = ""
        pane.takeFocus()
    }

    /**
     * Позиции идут от единицы, как в Git и строке состояния. При поиске
     * начало диапазона зависит от направления перехода.
     */
    function locate(previous = false) {
        if (!visible) {
            show("find")
        }
        if (mode === "line") {
            const row = /^(\d+)(?::(\d+))?$/.exec(term.text.trim())
            if (row && Number(row[1]) > 0) {
                hide()
                pane.go(Number(row[1]), Number(row[2] || 1))
            } else {
                feedback = labels.editorLine
            }
            return
        }
        if (!term.text) {
            return
        }

        term.last = term.text
        const start = previous ? input.selectionStart : input.selectionEnd
        match = pane.tools.find(term.text, exact, regex, start, previous)
        if (match.start === undefined) {
            feedback = match.invalid ? labels.editorPattern : labels.noMatch
        } else {
            input.select(match.start, match.end)
            pane.ensureVisible()
            feedback = ""
        }
    }

    /**
     * Меняем только найденное совпадение. Когда пользователь переставил
     * курсор вручную, первое нажатие заново находит подходящий диапазон.
     */
    function replaceOne() {
        if (match?.start === input.selectionStart && match.end === input.selectionEnd) {
            pane.actions.replace(input.selectionStart, input.selectionEnd, replacement.text)
            match = null
        }
        locate()
    }

    function replaceAll() {
        const count = pane.tools.replaceAll(term.text, replacement.text, exact, regex)
        feedback = count < 0 ? labels.editorPattern : labels.editorReplaced.replace("{count}", count)
        match = null
    }

    ColumnLayout {
        id: body
        width: bar.width - Skin.space.md * 2
        anchors.centerIn: parent
        spacing: Skin.space.sm
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.xs
            Search {
                id: term
                property string last: ""
                objectName: "editor-find-input"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                placeholderText: bar.mode === "line" ? bar.labels.editorLine : bar.labels.editorFind
                searchIcon: bar.width > Skin.limits.form
                clearLabel: bar.labels.clear
                onAccepted: bar.locate()
                onTextChanged: {
                    bar.match = null
                    bar.feedback = ""
                }
            }
            DeskButton {
                visible: bar.mode !== "line" && bar.width > Skin.limits.textTools
                text: "Aa"
                description: bar.labels.editorCase
                selected: bar.exact
                flatStyle: true
                onClicked: {
                    bar.exact = !bar.exact
                    bar.match = null
                }
            }
            DeskButton {
                visible: bar.mode !== "line" && bar.width > Skin.limits.textTools
                text: ".*"
                description: bar.labels.editorRegex
                selected: bar.regex
                flatStyle: true
                onClicked: {
                    bar.regex = !bar.regex
                    bar.match = null
                }
            }
            DeskButton {
                visible: bar.mode !== "line" && bar.width > Skin.limits.form
                symbol: "up"
                flatStyle: true
                description: bar.labels.previous
                onClicked: bar.locate(true)
            }
            DeskButton {
                symbol: bar.mode === "line" ? "right" : "down"
                flatStyle: true
                description: bar.labels.next
                onClicked: bar.locate()
            }
            DeskButton {
                visible: bar.mode !== "line" && bar.pane.writable
                symbol: "edit"
                flatStyle: true
                description: bar.labels.editorReplace
                selected: bar.mode === "replace"
                onClicked: bar.mode = selected ? "find" : "replace"
            }
            DeskButton {
                symbol: "close"
                flatStyle: true
                description: bar.labels.close
                onClicked: bar.hide()
            }
        }
        RowLayout {
            visible: bar.mode === "replace" && bar.pane.writable
            Layout.fillWidth: true
            spacing: Skin.space.xs
            Search {
                id: replacement
                objectName: "editor-replacement"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                searchIcon: false
                clearLabel: bar.labels.clear
                placeholderText: bar.labels.editorReplace
                onAccepted: bar.replaceOne()
            }
            DeskButton {
                text: bar.labels.editorReplace
                enabled: !!term.text
                flatStyle: true
                onClicked: bar.replaceOne()
            }
            DeskButton {
                objectName: "editor-replace-all"
                text: bar.labels.editorReplaceAll
                enabled: !!term.text
                Layout.maximumWidth: bar.width / 3
                onClicked: bar.replaceAll()
            }
        }
        Caption {
            visible: !!bar.feedback
            Layout.fillWidth: true
            text: bar.feedback
            color: Skin.colors.muted
        }
    }
}
