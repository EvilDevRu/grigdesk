pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: field
    required property var labels
    required property string title
    property bool secret: false
    property string hint: ""
    property alias text: input.text
    property alias editor: input
    signal accepted()
    spacing: Skin.space.sm
    Layout.fillWidth: true
    DbLabel {
        text: field.title
    }
    Search {
        id: input
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        searchIcon: false
        clearLabel: field.labels.clear
        placeholderText: field.hint || field.title
        echoMode: field.secret ? TextInput.Password : TextInput.Normal
        inputMethodHints: field.secret
            ? Qt.ImhHiddenText | Qt.ImhSensitiveData | Qt.ImhNoPredictiveText
            : Qt.ImhNoPredictiveText
        maximumLength: field.secret ? 4096 : 512
        onAccepted: field.accepted()
    }
}
