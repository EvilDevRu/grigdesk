pragma ComponentBehavior: Bound
import QtQuick
import "../state"

Item {
    id: slot
    required property Navigation nav
    required property AppEvents events
    required property WorkspaceContext context
    required property bool dock
    property int frameInset: 0
    readonly property var entry: dock ? nav.activeTool : nav.current
    readonly property string page: entry?.id || ""
    readonly property alias editor: documents.item
    // У загрузчика во время перехода ещё может быть прежнее содержимое.
    // Сверяем тип по странице, которая уже создана и владеет данными.
    readonly property var loadedView: view.item
    readonly property var board: loadedView?.page === "board" ? loadedView : null
    readonly property var pipeline: loadedView?.page === "pipeline" ? loadedView : null
    readonly property var reader: dock ? nav.desk.readers.dock : nav.desk.readers.section
    property var memories: new Map()
    property bool initialized: false
    readonly property bool inTerminal: isTerminal()
    readonly property var dialog: (inTerminal ? terminal.item : view.item)?.dialog || null
    signal leaving()

    // Обработчик смены страницы может выполниться до обновления inTerminal.
    // Для выбора загрузчика читаем новый идентификатор напрямую.
    function isTerminal() {
        return dock && page === "terminal"
    }

    // Вложенный экран обрабатывает «Назад» до перехода оболочки.
    function goBack() {
        const item = inTerminal ? terminal.item : view.item
        if (typeof item?.goBack === "function") {
            return item.goBack()
        }
        return typeof item?.navigateBack === "function" && item.navigateBack()
    }

    /**
     * Загружаем только выбранное представление. Имя файла берём исключительно
     * из встроенного реестра, даже если сервер прислал похожую карточку плагина.
     */
    function mount() {
        leaving()
        reader.reset()
        view.source = ""
        if (!page || page === "chats") {
            return
        }

        const descriptor = nav.sections.find(item => item.id === page)
        const machine = isTerminal()
        const path = machine ? "workspace/TerminalPanel.qml"
            : descriptor?.view || "workspace/WorkspacePanel.qml"
        if (!memories.has(page)) {
            memories.set(page, {})
        }
        const target = machine ? terminal : page === "editor" ? documents : view
        if (target.item) {
            return
        }

        // После выгрузки большой карточки в Qt 6.10.2 обработчик Connections
        // мог исчезнуть во время создания редактора. Завершаем сборку мусора
        // до первой загрузки редактора, повторное открытие идёт через target.item.
        if (target === documents) {
            gc()
        }

        target.setSource(Qt.resolvedUrl("../modules/" + path), {
            host: slot,
            page: page,
            memory: memories.get(page)
        })
    }

    onPageChanged: {
        if (initialized) {
            mount()
        }
    }
    Component.onCompleted: {
        initialized = true
        mount()
    }

    Connections {
        target: slot.events
        function onConnectionChanged() {
            documents.source = ""
            terminal.source = ""
            slot.memories.clear()
        }
    }
    // Вкладки, стек отмены и фоновые запросы редактора переживают смену раздела.
    // Первое открытие по-прежнему использует только встроенный реестр.
    Loader {
        id: documents
        anchors.fill: parent
        visible: slot.page === "editor"
        onStatusChanged: {
            if (status === Loader.Error) {
                slot.events.problem("invalid", false)
            }
        }
    }
    Loader {
        id: view
        anchors.fill: parent
        onStatusChanged: {
            if (status === Loader.Error) {
                slot.events.problem("invalid", false)
            }
        }
    }
    // Скрытие панели оставляет PTY открытым. Пока выбран другой инструмент,
    // его размеры и клавиатурный ввод не должны попадать в оболочку.
    Loader {
        id: terminal
        visible: slot.inTerminal
        enabled: visible
        Binding {
            when: terminal.visible
            terminal.width: slot.width
            terminal.height: slot.height
            restoreMode: Binding.RestoreNone
        }
        onStatusChanged: {
            if (status === Loader.Error) {
                slot.events.problem("invalid", false)
            }
        }
    }
}
