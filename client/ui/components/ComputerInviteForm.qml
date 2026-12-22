pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../theme"

ColumnLayout {
    id: form

    required property var labels
    required property bool issued

    property string prefix: "settings"
    property var addresses: []
    readonly property bool ready: !!input.name && !!input.address && !input.address.startsWith("0.0.0.0:")
    readonly property var input: ({
        name: name.text.trim(),
        address: address.text.trim()
    })

    spacing: Skin.space.md

    // Ни локальный порт окна, ни шаблон всех интерфейсов не годятся для привязки.
    // При нескольких сетях человек выбирает адрес или вводит его вручную.
    function start(listener, fallback = "") {
        name.clear()
        addresses = (listener?.addresses || []).filter(item => !item.startsWith("0.0.0.0:"))
        const preferred = listener?.address || ""
        address.text = preferred && !preferred.startsWith("0.0.0.0:") ? preferred
            : addresses.length === 1 ? addresses[0] : fallback
    }

    function focusName() {
        name.forceActiveFocus()
    }

    Caption {
        Layout.fillWidth: true
        visible: !form.issued
        text: form.labels.prefPairDeviceName
    }
    Search {
        id: name
        objectName: form.prefix + "PairName"
        Layout.fillWidth: true
        visible: !form.issued
        searchIcon: false
        clearLabel: form.labels.clear
        maximumLength: 40
        placeholderText: form.labels.inviteNameHint
    }
    Caption {
        Layout.fillWidth: true
        text: form.labels.prefServerAddress
    }
    Choice {
        Layout.fillWidth: true
        visible: !form.issued && form.addresses.length > 1
        label: form.labels.prefServerAddress
        items: form.addresses.map(item => ({
            id: item,
            label: item
        }))
        value: address.text
        onPicked: id => address.text = id
    }
    Search {
        id: address
        objectName: form.prefix + "PairAddress"
        Layout.fillWidth: true
        readOnly: form.issued
        searchIcon: false
        clearLabel: form.labels.clear
        placeholderText: form.labels.prefServerAddress
    }
}
