pragma ComponentBehavior: Bound
import QtQuick
import "../components"
import "../theme"

// В шапке подключения ширина надписи и зазор зависят от размера знака.
// На самой заставке используется только StartupWordmark.
Row {
    id: logo
    required property url wordmark
    height: Skin.sizes.iconAction
    spacing: height / 4

    GrigDeskMark {
        width: logo.height
        height: width
    }
    StartupWordmark {
        objectName: "connectionWordmark"
        anchors.verticalCenter: parent.verticalCenter
        anchors.alignWhenCentered: false
        width: logo.height * 6
        source: logo.wordmark
    }
}
