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
    readonly property var reader: dock ? nav.desk.readers.dock : nav.desk.readers.section
    property var memories: new Map()
    property bool initialized: false
    signal leaving()

    // Вложенный экран инструмента может обработать «Назад» раньше оболочки.
    // Для обычных одноуровневых панелей закрытие остаётся прежним.
    function back() {
        return typeof view.item?.navigateBack === "function" && view.item.navigateBack()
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
        const path = descriptor?.view || "workspace/WorkspacePanel.qml"
        if (!memories.has(page)) {
            memories.set(page, {})
        }
        view.setSource(Qt.resolvedUrl("../modules/" + path), {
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
            slot.memories.clear()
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
}
