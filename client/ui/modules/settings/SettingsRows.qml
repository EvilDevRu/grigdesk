pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../theme"

ColumnLayout {
    id: rows

    required property var pane
    property var fields: pane.fields

    readonly property var resources: fields.map(field => field.resource)
        .filter((id, index, list) => id !== "device" && list.indexOf(id) === index)

    Layout.fillWidth: true
    Layout.minimumWidth: 0
    visible: fields.length > 0
    spacing: 0

    // Загрузка и ошибка занимают место поля, к которому относятся.
    // Общие элементы над полями, например выбор исполнителя, остаются на месте.
    Repeater {
        model: rows.resources
        SettingsResource {
            required property string modelData
            Layout.minimumHeight: Skin.sizes.settingsLine
            pane: rows.pane
            resource: modelData
        }
    }
    Repeater {
        model: rows.fields
        SettingRow {
            required property var modelData
            field: modelData
            pane: rows.pane
        }
    }
}
