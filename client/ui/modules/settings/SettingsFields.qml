pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../theme"

Column {
    id: list

    required property var pane
    required property var fields
    property bool compactNumbers: false

    Layout.fillWidth: true
    Layout.minimumWidth: 0

    // У модели без выбора скорости последнее поле скрыто. Разделитель нужен
    // только между видимыми строками, поэтому берём их порядок у колонки.
    Repeater {
        model: list.fields
        SettingRow {
            required property var modelData
            width: list.width
            pane: list.pane
            field: modelData
            divider: !Positioner.isLastItem
            inputWidth: list.compactNumbers && number ? Skin.sizes.narrowField : Skin.sizes.settingsChoice
        }
    }
}
