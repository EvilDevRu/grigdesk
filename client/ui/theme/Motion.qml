import QtQuick

QtObject {
    readonly property int wordmark: speed ? 800 : 0
    readonly property int pulse: 1200
    // Полный оборот индикатора работы в списке чатов и на экране запуска.
    readonly property int spin: speed ? 850 : 0
    readonly property int startupDelay: 500
    readonly property int wave: speed ? 4800 : 0
    required property int speed
    readonly property int feedback: [0, 70, 140][speed]
    readonly property int hint: 450
    readonly property int details: 650
    readonly property int action: 350
    readonly property int copied: 1250
    readonly property int toast: 12000
    readonly property int search: 260
}
