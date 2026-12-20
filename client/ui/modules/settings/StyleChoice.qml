import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Choice {
    id: picker
    required property string key
    required property var draft
    required property var labels
    signal change(string field, var next)

    Layout.fillWidth: true
    Layout.minimumWidth: 0
    label: labels[key]
    items: Skin.options.items(key, labels)
    value: String(draft[key])
    onPicked: id => change(key, key === "typeface" ? id : Number(id))
}
