import QtQuick

// Всплывающие карточки — подмножество доступных оповещений. Скрытие
// меняет только это подмножество, окончательный состав задаёт источник.
QtObject {
    id: queue

    property var items: []
    property var toastKeys: []
    readonly property var toasts: items.filter(item => toastKeys.includes(item.key))

    signal arrived()

    /**
     * Ключ включает версию запроса. Повторный снимок не воскрешает закрытые
     * тосты и не пересоздаёт карточки во время нажатия кнопки.
     */
    function sync(next) {
        const previous = new Set(items.map(item => item.key))
        const fresh = next.filter(item => !previous.has(item.key))

        if (!fresh.length && next.length === items.length
                && next.every((item, index) => items[index].key === item.key)) {
            return
        }

        items = next
        toastKeys = next.filter(item => !previous.has(item.key) || toastKeys.includes(item.key))
            .map(item => item.key)
        if (fresh.length) {
            arrived()
        }
    }

    function dismiss(key) {
        toastKeys = toastKeys.filter(id => id !== key)
    }

    function dismissAll() {
        toastKeys = []
    }

    function remove(key) {
        sync(items.filter(item => item.key !== key))
    }
}
