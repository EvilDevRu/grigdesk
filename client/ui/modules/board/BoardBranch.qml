import QtQuick

// Один читатель ведёт только свой запрос. Отмена сбрасывает также
// отложенное чтение PageReader, чтобы старый ответ не попал в новый каталог.
QtObject {
    id: branch
    required property var reader
    property string driver: ""
    signal received(string id, var reply)

    // Запоминаем адрес до старта чтения. Получив ответ, освобождаем
    // канал до вызова обработчика, чтобы он мог взять следующую доску.
    function load(item, background) {
        driver = item.id
        reader.fetch({
            module: "board",
            kind: "list",
            driver,
            generation: item.generation,
            previousSnapshot: item.snapshotId || "",
            background
        })
    }

    function reset() {
        reader.reset()
        driver = ""
    }

    property Connections listener: Connections {
        target: branch.reader
        function onReceived(reply) {
            const id = branch.driver
            if (id) {
                branch.driver = ""
                branch.received(id, reply)
            }
        }
    }
}
