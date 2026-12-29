import QtQuick
import "../theme"

DeskButton {
    required property var labels
    required property string language
    readonly property string address: language === "ru"
        ? "https://grigdesk.com/ru/privacy/" : "https://grigdesk.com/privacy/"
    property bool failed: false

    objectName: "privacyPolicy"
    text: failed ? address : labels.privacyPolicy
    description: address
    flatStyle: true
    font.pixelSize: Skin.text.caption
    onClicked: failed = !Qt.openUrlExternally(address)
}
