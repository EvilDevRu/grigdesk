import QtQuick

QtObject {
    required property int speed
    readonly property int feedback: [0, 70, 140][speed]
    readonly property int hint: 450
    readonly property int details: 650
    readonly property int action: 350
    readonly property int copied: 1250
    readonly property int search: 260
}
