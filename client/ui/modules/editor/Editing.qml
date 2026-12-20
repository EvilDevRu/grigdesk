import QtQuick

QtObject {
    id: editing
    required property var pane
    readonly property var input: pane.input
    readonly property var tools: pane.tools
    readonly property var session: pane.session
    readonly property string row: currentLine(pane.line, tools.revision)
    readonly property string before: row.slice(0, pane.column - 1)
    readonly property string after: row.slice(pane.column - 1)
    property var items: []
    property int index: 0
    property int prefix: 0

    function currentLine(line, revision) {
        return tools.lineText(line)
    }

    /**
     * Документ проверяет границы диапазона и объединяет изменение в Undo.
     * Позицию переносим только после принятой правки, включая удаление.
     */
    function replace(start, end, value) {
        pane.cursors = []
        const updated = tools.edit([{start, end}], value)
        if (updated.length) {
            input.cursorPosition = updated[0].end
        }
    }

    /**
     * Для ссылки используем координаты фактического диапазона. Текст может
     * содержать обратные кавычки, поэтому длину ограды выбираем по содержимому.
     */
    function assist(prompt) {
        const start = tools.lineAt(input.selectionStart)
        const end = tools.lineAt(Math.max(input.selectionStart, input.selectionEnd - 1))
        const data = input.selectedText || tools.lineText(start)
        if (data.length > 12000) {
            session.fail("editorFragment")
            return
        }
        const runs = data.match(/`{3,}/g) || []
        const longest = runs.reduce((max, run) => Math.max(max, run.length), 2)
        const fence = "`".repeat(longest + 1)
        const title = pane.path + ":" + start + (end === start ? "" : "-" + end)
        const heading = prompt ? pane.labels[prompt] + "\n" : ""
        session.compose(heading + title + "\n" + fence + "\n" + data + "\n" + fence)
    }

    /**
     * Явное выделение имеет приоритет. Для курсора внутри имени берём обе
     * половины идентификатора на этой строке, включая префикс переменной PHP.
     */
    function identifier() {
        const chosen = input.selectedText
        if (chosen && !chosen.includes("\n")) {
            return chosen
        }
        return (before.match(/[\w$]+$/)?.[0] || "") + (after.match(/^[\w$]+/)?.[0] || "")
    }

    /**
     * При подключённом сервере сначала запрашиваем точные координаты символа.
     * Поиск по тексту доступен также в учебном проекте и без языкового сервера.
     */
    function navigate(usages) {
        const word = identifier()
        const action = usages ? "references" : "definition"
        if (word && !session.support.query(action, word)) {
            session.surface.sidebar.search.symbol(word, usages)
        }
    }

    function clearMenu() {
        items = []
        index = 0
    }

    /**
     * Сохраняем длину набранной части до показа списка. Локальные имена
     * готовы сразу, результаты сервера могут дополнить их позже.
     */
    function complete() {
        const part = before.match(/[a-zA-Z_]\w*$/)?.[0] || ""
        prefix = part.length
        index = 0
        items = tools.suggestions(part)
        session.support.query("completion", part)
    }

    /**
     * Оставляем только имена с нужным началом. Подсказки сервера идут первыми,
     * совпадения из локального списка не создают повторных строк.
     */
    function merge(names, part) {
        const candidates = Array.from(names).filter(name =>
            name.length > part.length && name.toLowerCase().startsWith(part.toLowerCase()))
        if (candidates.length) {
            items = Array.from(new Set(candidates.concat(items))).slice(0, 60)
            index = 0
        }
    }

    /**
     * При выборе дописываем только текущее незавершённое имя. Закрытие списка
     * возвращает обычную обработку Enter и Tab документу.
     */
    function insertSuggestion(row = index) {
        const value = items[row]
        if (value) {
            replace(input.cursorPosition - prefix, input.cursorPosition, value)
        }
        clearMenu()
    }

    /**
     * Повторное нажатие добавляет ближайшее совпадение, не захватывая
     * занятые диапазоны после прохода через конец документа.
     */
    function next() {
        if (!input.selectedText) {
            input.selectWord()
            return
        }
        if (input.selectedText.includes("\n")) {
            return
        }
        const ranges = pane.cursors.length ? pane.cursors
            : [{start: input.selectionStart, end: input.selectionEnd}]
        const match = tools.find(input.selectedText, true, false, ranges[ranges.length - 1].end, false)
        if (match.start === undefined || ranges.some(r => r.start < match.end && r.end > match.start)) {
            return
        }
        pane.cursors = ranges.concat([match])
        input.select(match.start, match.end)
    }

    /**
     * Все курсоры меняют текст одной командой отмены. Редактор платформы
     * сохраняет ответственность за IME и системные сочетания клавиш.
     */
    function multiple(event) {
        if (!pane.cursors.length) {
            return false
        }
        const back = event.key === Qt.Key_Backspace
        const del = event.key === Qt.Key_Delete
        const enter = event.key === Qt.Key_Enter || event.key === Qt.Key_Return
        const value = back || del ? "" : enter ? "\n" : event.key === Qt.Key_Tab ? pane.indent : event.text
        if ((!back && !del && !value) || event.modifiers & (Qt.ControlModifier | Qt.AltModifier)) {
            pane.cursors = []
            return false
        }
        pane.cursors = tools.edit(pane.cursors, value, back ? -1 : del ? 1 : 0)
        if (pane.cursors.length) {
            input.cursorPosition = pane.cursors[pane.cursors.length - 1].end
        }
        return true
    }

    /**
     * Выделение до начала следующей строки не включает эту строку. Целиком
     * заменяем затронутый диапазон, чтобы отмена восстанавливала все строки.
     */
    function transform(operation) {
        const first = tools.lineAt(input.selectionStart)
        const last = tools.lineAt(Math.max(input.selectionStart, input.selectionEnd - 1))
        const start = tools.offset(first, 1)
        const end = tools.offset(last, tools.lineText(last).length + 1)
        const rows = tools.source().slice(start, end).split("\n")
        const result = operation(rows).join("\n")
        replace(start, end, result)
        if (first < last) {
            input.select(start, start + result.length)
        }
    }

    /**
     * Для снятия комментариев маркер должен быть у каждой содержательной строки.
     * Сохраняем исходную глубину отступов и пропускаем пустые строки.
     */
    function comment() {
        const xml = /\.(html?|xml|svg|md)$/i.test(pane.path)
        const css = /\.css$/i.test(pane.path)
        const marker = xml ? "<!--" : css ? "/*" : /\.(py|sh|bash|rb|yml|yaml|toml|ps1)$/i.test(pane.path)
            ? "#" : /\.(sql|lua)$/i.test(pane.path) ? "--" : /\.ini$/i.test(pane.path) ? ";" : "//"
        const end = xml ? "-->" : css ? "*/" : ""
        transform(rows => {
            const remove = rows.every(row => !row.trim()
                || row.trim().startsWith(marker) && row.trim().endsWith(end))
            return rows.map(row => {
                if (!row.trim()) {
                    return row
                }
                if (!remove) {
                    return row.replace(/^(\s*)/, "$1" + marker + " ") + (end ? " " + end : "")
                }
                const offset = row.indexOf(marker)
                const limit = end ? row.lastIndexOf(end) : row.length
                const content = row.slice(offset + marker.length, limit).replace(/^ /, "")
                const rest = end ? content.replace(/ $/, "") + row.slice(limit + end.length) : content
                return row.slice(0, offset) + rest
            })
        })
    }

    /**
     * Строка наследует текущий отступ. Между парными скобками оставляем
     * закрывающую на исходной глубине, а курсор на вложенной строке.
     */
    function newline() {
        const ws = before.match(/^\s*/)[0]
        const block = /[({[]\s*$/.test(before)
        const growth = block || /:\s*$/.test(before) ? pane.indent : ""
        const line = "\n" + ws + growth
        const closing = block && /^\s*[\]})]/.test(after) ? "\n" + ws : ""
        const position = input.selectionStart + line.length
        replace(input.selectionStart, input.selectionEnd, line + closing)
        input.cursorPosition = position
    }

    /**
     * При выделении отступ меняется одновременно у всех затронутых строк.
     * Без выделения Tab вставляет одну порцию пробелов или символ табуляции.
     */
    function tab(back) {
        if (back) {
            transform(rows => rows.map(row => row.startsWith(pane.indent)
                ? row.slice(pane.indent.length) : row.replace(/^\s/, "")))
        } else if (input.selectedText) {
            transform(rows => rows.map(row => pane.indent + row))
        } else {
            replace(input.cursorPosition, input.cursorPosition, pane.indent)
        }
    }

    /**
     * Существующая парная кавычка или скобка пропускается. Выделение
     * оборачиваем за одну правку, обычный текст принимает сам TextEdit.
     */
    function pair(event) {
        const ch = event.text
        const pairs = {"(": ")", "[": "]", "{": "}", "'": "'", "\"": "\"", "`": "`"}
        if (event.key === Qt.Key_Backspace && !input.selectedText && after.length
                && pairs[before.slice(-1)] === after[0]) {
            replace(input.cursorPosition - 1, input.cursorPosition + 1, "")
            return true
        }
        if (!ch || ch.length !== 1) {
            return false
        }
        if (!input.selectedText && ch === after[0] && Object.values(pairs).includes(ch)) {
            input.cursorPosition++
            return true
        }
        if (!pairs[ch] || !input.selectedText && (/^\w/.test(after)
                || ch === pairs[ch] && /[\w\\]$/.test(before))) {
            return false
        }
        const caret = input.selectionEnd + 1
        replace(input.selectionStart, input.selectionEnd, ch + input.selectedText + pairs[ch])
        input.cursorPosition = caret
        return true
    }

    /**
     * Открытый список принимает навигацию и подтверждение. Остальные клавиши
     * закрывают список и продолжают обычный ввод в документе.
     */
    function menuKey(key) {
        if (!items.length) {
            return false
        }
        if (key === Qt.Key_Down || key === Qt.Key_Up) {
            index = (index + (key === Qt.Key_Down ? 1 : -1) + items.length) % items.length
            return true
        }
        if ([Qt.Key_Return, Qt.Key_Enter, Qt.Key_Tab].includes(key)) {
            insertSuggestion()
            return true
        }
        clearMenu()
        return false
    }

    /**
     * Событие поглощается только при выполненной операции. Навигация,
     * буфер обмена, ввод с раскладками и Undo остаются у Qt.
     */
    function key(event) {
        if (input.readOnly || input.inputMethodComposing) {
            return
        }
        const key = event.key
        if ([Qt.Key_Control, Qt.Key_Shift, Qt.Key_Alt, Qt.Key_Meta].includes(key)) {
            return
        }
        session.support.pending = ""
        if (menuKey(key)) {
            event.accepted = true
            return
        }
        if (event.modifiers === Qt.ControlModifier && key === Qt.Key_D) {
            next()
        } else if (event.modifiers === Qt.ControlModifier && key === Qt.Key_Space) {
            complete()
        } else if (event.modifiers === Qt.ControlModifier && key === Qt.Key_Slash) {
            comment()
        } else if (multiple(event)) {
            event.accepted = true
            return
        } else if (event.modifiers & (Qt.ControlModifier | Qt.AltModifier | Qt.MetaModifier)) {
            return
        } else if (key === Qt.Key_Tab || key === Qt.Key_Backtab) {
            tab(key === Qt.Key_Backtab)
        } else if (key === Qt.Key_Return || key === Qt.Key_Enter) {
            newline()
        } else if (!pair(event)) {
            return
        }
        event.accepted = true
    }
}
