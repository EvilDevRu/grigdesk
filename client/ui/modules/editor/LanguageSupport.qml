import QtQuick
import GrigDesk.Editor 1.0

QtObject {
    id: support
    required property var session
    readonly property var labels: session.labels
    readonly property var active: session.files.current
    // Путь на другой машине может совпасть с местной папкой. Подсказки
    // местного процесса доступны только для документов этого компьютера.
    readonly property bool local: session.desk.port > 0
    readonly property var info: local && active && session.root
        ? service.inspect(session.root, active.path) : ({})
    readonly property bool connected: local && service.ready && !!active && service.path === active.path
    readonly property var problems: connected && !delay.running ? service.problems : []
    readonly property bool offered: !!service.name || !!info.name
    readonly property string title: service.name
        ? labels.editorLspStop.replace("{name}", service.name)
        : !info.executable ? labels.editorLspMissing.replace("{name}", info.name || "")
        : labels.editorLspStart.replace("{name}", info.name)
    property bool details: false
    property int position: 0
    property string identifier: ""
    property int cursor: -1
    property string pending: ""

    /**
     * Запуск только по кнопке с указанием программы и точной папки.
     * Выбор разрешает одну сессию до смены рабочей копии или явной остановки.
     */
    function toggle() {
        if (service.name) {
            stop()
            return
        }
        if (!info.executable) {
            session.fail("editorLspMissing")
            return
        }
        const path = active.path
        const folder = session.root
        const exe = info.executable
        const prompt = labels.editorLspHint + "\n\n" + exe + "\n\n" + folder
        session.prompt(title, prompt, labels.confirm, () => {
            if (local && session.root === folder && active?.path === path) {
                service.start(folder, path, exe)
            }
        })
    }

    /**
     * После смены рабочей копии убираем и запросы, и видимую диагностику.
     * Отложенная отправка текста прежнего документа отменяется.
     */
    function stop() {
        delay.stop()
        pending = ""
        details = false
        service.stop()
    }

    /**
     * Язык определяется по активному пути. При отсутствии подходящей вкладки
     * закрываем виртуальную версию без передачи текста другого документа.
     */
    function sync() {
        delay.stop()
        if (!local || !service.ready) {
            return
        }
        if (active && active.loaded && !active.special && active.writable) {
            service.sync(active.path, active.tools.source())
        } else {
            service.sync("", "")
        }
    }

    /**
     * Непосредственно перед запросом отправляем последнюю редакцию.
     * Запоздавшие результаты для предыдущей позиции курсора отбрасываем.
     */
    function query(action, word) {
        sync()
        if (!connected) {
            return false
        }
        cursor = active.input.cursorPosition
        pending = action
        identifier = word
        service.query(action, active.line, active.column)
        return true
    }

    function accepts(action) {
        return connected && pending === action && cursor === active.input.cursorPosition && !delay.running
    }

    /**
     * Список проблем просматривается циклически в обоих направлениях.
     * Позиции из сервера уже приведены к системе координат редактора.
     */
    function select(index) {
        if (problems.length) {
            details = true
            position = (index + problems.length) % problems.length
            const row = problems[position]
            active.go(row.line, row.column)
        }
    }

    onLocalChanged: {
        if (!local && service.name) {
            stop()
        }
    }
    onActiveChanged: {
        pending = ""
        details = false
        if (service.ready) {
            Qt.callLater(sync)
        }
    }
    readonly property Timer delay: Timer {
        interval: 260
        onTriggered: support.sync()
    }
    readonly property Connections editorEvents: Connections {
        target: support.active?.input || null

        /**
         * Диагностика старой версии пропадает до ближайшей отправки текста.
         * Отложенный запрос не должен открыть подсказки для другой позиции.
         */
        function onTextChanged() {
            if (service.ready) {
                support.pending = ""
                delay.restart()
            }
        }
    }
    readonly property Connections sessionEvents: Connections {
        target: support.session
        function onReset() {
            support.stop()
        }
    }
    readonly property Connections files: Connections {
        target: support.session.files

        /**
         * Уведомляем о сохранённой версии только при совпадении текста с диском.
         * Продолжение набора во время записи не выдаём за сохранённый документ.
         */
        function onSaved(path) {
            if (support.active?.path === path && !support.active.dirty) {
                support.sync()
                if (support.connected) {
                    service.saved()
                }
            }
        }
    }

    readonly property LanguageClient service: LanguageClient {
        id: service
        onStateChanged: {
            if (ready && !path) {
                Qt.callLater(support.sync)
            }
        }
        onDiagnostics: support.position = 0
        onFailure: support.session.fail("editorLspFailure")
        onSuggestions: names => {
            if (support.accepts("completion") && support.active.input.activeFocus) {
                support.active.actions.merge(names, support.identifier)
            }
        }
        onLocations: (action, rows) => {
            if (!support.accepts(action)) {
                return
            }
            const search = support.session.surface.sidebar.search
            if (rows.length === 1 && action === "definition") {
                const target = rows[0]
                support.session.files.open(target.path, target.line, target.column)
            } else if (rows.length) {
                search.locations(support.identifier, rows)
            } else if (support.identifier) {
                search.symbol(support.identifier, action === "references")
            }
        }
    }
}
