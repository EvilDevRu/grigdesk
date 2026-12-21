import QtQuick
import "../../components"

Search {
    required property var labels
    property bool sensitive: true

    searchIcon: false
    clearLabel: labels.clear
    maximumLength: 4096
    echoMode: sensitive ? TextInput.Password : TextInput.Normal
    inputMethodHints: Qt.ImhSensitiveData | Qt.ImhNoPredictiveText | Qt.ImhNoAutoUppercase
}
