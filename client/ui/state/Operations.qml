import QtQuick

QtObject {
    id: registry
    property var active: []
    readonly property bool busy: active.length > 0
    readonly property var visible: active.filter(job => !!job.label)

    /**
     * Учитываем экземпляр операции, чтобы завершение одного раздела
     * не разблокировало смену подключения во время работы другого.
     */
    function update(job, running) {
        const exists = active.includes(job)
        if (running && !exists) {
            active = active.concat([job])
        } else if (!running && exists) {
            active = active.filter(item => item !== job)
        }
    }
}
