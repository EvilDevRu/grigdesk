pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Item {
    id: stack
    required property var session
    readonly property var labels: session.labels
    readonly property var surface: session.surface
    readonly property bool dirty: tabs.some(tab => tab.dirty)
    readonly property bool split: !!second && width >= Skin.limits.editorSplit
    property var tabs: []
    property var current: null
    property var first: null
    property var second: null
    property var saving: null
    property bool otherSide: false
    property int ratio: 50
    property bool sample: true
    // Вкладки, ждущие перечитывания после записи Git, пока сессия занята
    // сохранением соседней вкладки или ещё не готова.
    property var pendingCheck: null
    signal selected()
    signal saved(string path)

    function unsaved() {
        return tabs.filter(tab => tab.dirty).map(tab => tab.path).join("\n")
    }

    function get(path) {
        return tabs.find(tab => tab.path === path)
    }

    /**
     * При смене фокуса внутри пары панели остаются на своих местах.
     * Переход на третью вкладку заменяет только активную сторону.
     */
    function activate(tab, line = 0, column = 1, focus = true) {
        if (!tab || !tabs.includes(tab)) {
            return
        }
        session.git.endReview()
        session.opening.reset()
        if (tab !== first && tab !== second) {
            if (current && current === second) {
                second = tab
            } else {
                first = tab
            }
        }
        current = tab
        surface.showDocument()
        session.reveal(tab.path)
        if (line > 0) {
            tab.go(line, column)
        } else if (focus) {
            tab.takeFocus()
        }
        selected()
    }

    /**
     * Разделение показывает два самостоятельных документа. При возврате
     * к одной панели сохраняем активную вкладку и положение курсора.
     */
    function splitView() {
        if (second) {
            first = current
            second = null
            return
        }
        if (tabs.length < 2) {
            session.fail("editorPin")
            surface.openPicker()
            return
        }
        first = current
        second = tabs[tabs.length - 1] === first ? tabs[tabs.length - 2] : tabs[tabs.length - 1]
        session.git.endReview()
    }

    /**
     * У каждой вкладки собственный документ и история отмены. Повторный
     * переход к открытому пути никогда не перезаписывает буфер.
     */
    function open(path, line = 0, column = 1) {
        const tab = get(path)
        if (tab) {
            activate(tab, line, column)
            return
        }
        session.readDocument("file", {path}, data => {
            const item = source.createObject(stack, {path})
            if (!item) {
                session.fail("invalid")
                return
            }
            item.load(data)
            tabs = tabs.concat([item])
            activate(item, line, column)
        })
    }

    /**
     * Создание резервирует имя на диске до появления вкладки. При совпадении
     * с открытым документом сохраняем его текущий текст и историю.
     */
    function create(path) {
        if (!session.ready || session.writing || !path || get(path)) {
            session.fail("editorChanged")
            return
        }
        session.operation = "editorCreate"
        session.request(session.saving, "create", {path, content: ""}, () => {
            session.refresh()
            open(path)
        })
    }

    /**
     * Редактирование во время записи разрешено. Квитанция подтверждает
     * отправленный снимок, а более свежий текст остаётся несохранённым.
     */
    function save(tab, version = "", after = null) {
        if (session.writing || !tab || !tab.writable || !tab.dirty) {
            return
        }
        if (tab.external && !version) {
            session.fail("editorChanged")
            return
        }
        session.watch.reset()
        session.failure = ""
        saving = tab
        session.operation = "editorSave"
        if (session.desk.prefs.editorTrim) {
            tab.tools.replaceAll("[ \\t]+(?=\\n|$)", "", true, true)
        }
        const content = tab.value()
        const args = {path: tab.path, version: version || tab.version, content}
        session.request(session.saving, "save", args, receipt => {
            saving = null
            tab.acknowledge(receipt.version, content)
            session.git.reload()
            saved(tab.path)
            if (after) {
                after()
            }
        }, reason => {
            saving = null
            session.fail(reason)
            check(tab)
        })
    }

    /**
     * Каждая вкладка получает отдельную квитанцию. Очередь прерывается
     * при первой ошибке без повторной отправки файлов.
     */
    function saveAll(remaining = tabs.filter(tab => tab.dirty)) {
        const [next, ...rest] = remaining.filter(tab => tabs.includes(tab) && tab.dirty)
        if (next) {
            save(next, "", () => saveAll(rest))
        }
    }

    /**
     * После записи Git перечитываем даже фоновые вкладки затронутых файлов.
     * Для этого используем одну очередь проверки версий и один снимок статуса.
     * Ответ действия приходит раньше, чем завершится сохранение соседней вкладки:
     * очередь ждёт конца записи и готовности сессии, а не теряется.
     */
    function checkPaths(paths) {
        const touched = new Set(paths)
        const queue = tabs.filter(tab => touched.has(tab.path))

        if (queue.length) {
            pendingCheck = queue
            runPendingCheck()
        }
    }

    /**
     * Запуск отложенной очереди одним снимком статуса. Пока идёт запись или сессия
     * не готова, очередь остаётся и дождётся сигнала сессии.
     */
    function runPendingCheck() {
        if (!pendingCheck || session.writing || !session.ready) {
            return
        }
        const queue = pendingCheck

        pendingCheck = null
        session.watch.reset()
        check(queue.shift(), queue)
    }

    /**
     * Сервер отдаёт полный текст только при смене версии. Вкладка с правками
     * хранит обе версии, пока пользователь сам не решит конфликт.
     */
    function check(tab = current, remaining = null) {
        if (!tab || !tab.version) {
            return
        }
        if (session.writing || session.watch.busy || !session.ready) {
            if (remaining) {
                pendingCheck = [tab, ...remaining].filter(item => tabs.includes(item))
            }
            return
        }
        const advance = () => {
            while (remaining?.length) {
                const next = remaining.shift()
                if (tabs.includes(next)) {
                    check(next, remaining)
                    return
                }
            }
        }
        const args = {path: tab.path, version: tab.version}
        session.request(session.watch, "file", args, data => {
            if (!tabs.includes(tab) || tab.version !== args.version) {
                advance()
                return
            }
            tab.missing = ""
            if (data.unchanged) {
                tab.external = null
            } else if (tab.dirty) {
                tab.external = data
            } else {
                tab.load(data)
            }
            if (!data.unchanged) {
                if (!remaining) {
                    session.git.reload()
                } else if (tab === current) {
                    session.git.annotate()
                }
            }
            advance()
        }, reason => {
            if (tabs.includes(tab)) {
                tab.missing = reason
            }
            advance()
        })
    }

    /**
     * Закрытие вкладки с правками требует подтверждения. Пока ожидается
     * ответ о сохранении, документ должен оставаться доступен обработчику.
     */
    function close(tab) {
        if (!tab || saving === tab) {
            return
        }
        if (tab.dirty) {
            session.prompt(labels.editorUnsaved, tab.path, labels.editorDiscard, () => remove(tab))
        } else {
            remove(tab)
        }
    }

    /**
     * Перед уничтожением панели отзываем связанные чтения. При закрытии
     * одной из двух сторон фокус переходит к оставшемуся документу.
     */
    function remove(tab) {
        const index = tabs.indexOf(tab)
        if (index < 0) {
            return
        }
        session.annotate.reset()
        tabs = tabs.filter(item => item !== tab)
        if (tab === first || tab === second) {
            first = tab === first ? second : first
            second = null
        }
        if (tab === current) {
            current = null
            const next = first || tabs[Math.min(index, tabs.length - 1)]
            if (next) {
                activate(next)
            } else {
                surface.showPanel(surface.panel)
            }
        }
        tab.destroy()
    }

    Connections {
        target: stack.session

        /**
         * Компоненты вкладок создаются динамически и переживают смену раздела.
         * Только подтверждённая смена рабочей копии уничтожает документы.
         */
        function onReset() {
            const old = stack.tabs
            stack.first = null
            stack.second = null
            stack.current = null
            stack.tabs = []
            stack.pendingCheck = null
            for (const tab of old) {
                tab.destroy()
            }
        }

        function onWritingChanged() {
            stack.runPendingCheck()
        }

        function onReadyChanged() {
            stack.runPendingCheck()
        }

        /**
         * Учебный проект при первом входе показывает пример. Дальнейшие обновления
         * только сверяют версию активной вкладки и не открывают закрытые файлы.
         */
        function onRefresh() {
            if (stack.sample && !stack.session.desk.localMode) {
                stack.sample = false
                stack.open("app/Pricing/Discount.php", 18)
            } else {
                stack.check()
            }
        }
    }
    Timer {
        interval: 5000
        repeat: true
        running: stack.visible && stack.session.desk.localMode && !!stack.current
            && stack.session.desk.active && !stack.session.desk.dialogOpen
        onTriggered: {
            stack.otherSide = stack.split && !stack.otherSide
            const other = stack.current === stack.first ? stack.second : stack.first
            stack.check(stack.otherSide ? other : stack.current)
        }
    }
    Component {
        id: source
        SourcePane {
            session: stack.session
            readonly property bool rightPane: stack.split && stack.second === this
            visible: stack.split ? rightPane || stack.first === this : stack.current === this
            x: rightPane ? divider.x + divider.width : 0
            width: stack.split && !rightPane ? divider.x : stack.width - x
            height: stack.height
        }
    }
    Divider {
        id: divider
        visible: stack.split
        height: parent.height
        rightSide: false
        x: Math.round(parent.width * stack.ratio / 100)
        startWidth: x
        label: stack.labels.editorSplit
        onResizeTo: value => stack.ratio = Math.max(30, Math.min(70, 100 * value / stack.width))
        onRestore: stack.ratio = 50
    }
    ColumnLayout {
        visible: !stack.current && stack.session.ready && !stack.session.loadingDocument
        anchors.centerIn: parent
        width: Math.min(stack.width - Skin.space.section, Skin.sizes.editorMin)
        spacing: Skin.space.md
        Glyph {
            Layout.alignment: Qt.AlignHCenter
            size: Skin.sizes.avatar
            name: "code"
            ink: Skin.colors.accent
        }
        Caption {
            Layout.fillWidth: true
            Layout.bottomMargin: Skin.space.md
            text: stack.labels.editorEmpty
            horizontalAlignment: Text.AlignHCenter
            wrapMode: Text.Wrap
            color: Skin.colors.muted
        }
        DeskButton {
            Layout.alignment: Qt.AlignHCenter
            symbol: "folder"
            text: stack.labels.editorQuick + "   " + Commands.quickFile
            onClicked: stack.surface.openPicker()
        }
        DeskButton {
            Layout.alignment: Qt.AlignHCenter
            symbol: "search"
            text: stack.labels.editorSearchProject + "   " + Commands.projectSearch
            flatStyle: true
            onClicked: stack.surface.search()
        }
    }
}
