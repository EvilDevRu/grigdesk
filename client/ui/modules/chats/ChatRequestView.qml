pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts

// Каждая версия запроса получает свой документ и положение прокрутки.
// Сверка очереди без замены выбранной записи сохраняет их и фокус.
Repeater {
    id: view

    required property ChatRequests requests
    required property var labels
    required property var entry
    required property ChatImageViewer imageViewer
    property string prefix: ""

    model: entry ? [entry] : []
    delegate: Loader {
        id: slot

        required property var modelData

        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumWidth: 0
        Layout.minimumHeight: 0
        visible: !view.imageViewer?.frame
        sourceComponent: modelData.kind === "ssh" ? ssh : standard

        Component {
            id: ssh
            ChatSshApproval {
                requests: view.requests
                entry: slot.modelData
                labels: view.labels
                prefix: view.prefix
            }
        }
        Component {
            id: standard
            ChatRequestDetails {
                requests: view.requests
                entry: slot.modelData
                imageViewer: view.imageViewer
                labels: view.labels
                prefix: view.prefix
            }
        }
    }
}
