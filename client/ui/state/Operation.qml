import QtQuick

QtObject {
    id: job
    required property Operations registry
    required property bool running
    property string label: ""
    property string description: ""
    property string symbol: "spark"
    property bool attached: false
    signal activate()

    // Владелец операции живёт столько же, сколько её состояние. Закрытие
    // временного представления не влияет на запись и фоновый опрос.
    Component.onCompleted: {
        attached = true
        registry.update(job, running)
    }
    onRunningChanged: {
        if (attached) {
            registry.update(job, running)
        }
    }
    Component.onDestruction: {
        if (registry) {
            registry.update(job, false)
        }
    }
}
