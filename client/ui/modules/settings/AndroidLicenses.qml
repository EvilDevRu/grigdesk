pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: view
    required property var labels
    required property var licenses
    property string selected: "LGPL-3"
    property bool expanded: false

    spacing: Skin.space.md

    Caption {
        Layout.fillWidth: true
        text: view.labels.androidLibraries
        color: Skin.colors.soft
        wrapMode: Text.Wrap
    }
    DeskButton {
        objectName: "showLicenses"
        Layout.maximumWidth: view.width
        text: view.labels.androidLicenses
        dropdown: true
        dropdownOpen: view.expanded
        onClicked: view.expanded = !view.expanded
    }
    Choice {
        objectName: "licensePicker"
        visible: view.expanded
        Layout.fillWidth: true
        label: view.labels.androidLicenses
        items: view.licenses
        value: view.selected
        onPicked: id => view.selected = id
    }
    // Не раскладываем тысячи строк остальных лицензий. Для чтения выбранной
    // используем общую прокрутку вкладки, без вложенного захвата жестов.
    Loader {
        active: view.expanded
        visible: active
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        sourceComponent: Caption {
            objectName: "licenseText"
            text: view.licenses.find(row => row.id === view.selected)?.text || ""
            font.pixelSize: Skin.text.caption
            wrapMode: Text.Wrap
            elide: Text.ElideNone
        }
    }
}
