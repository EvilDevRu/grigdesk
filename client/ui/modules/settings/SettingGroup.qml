pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: group
    required property var source
    readonly property var pane: source.pane
    readonly property var catalog: pane.desk.catalog
    readonly property bool modelField: source.kind === "model"
    readonly property var model: catalog.modelByKey(catalog.key(source.value))
    readonly property bool restricted: source.field.requiresCapability === "untrustedText"

    spacing: Skin.space.md

    // Имя модели не разбирается по разделителям, оно может содержать «/».
    // Для данных извне оставляем только исполнителей с нужным протоколом.
    function choices() {
        return pane.book.modelItems().filter(entry => !entry.id || !restricted
            || !!catalog.modelByKey(entry.id)?.untrustedText)
    }

    Choice {
        objectName: "pref-" + group.source.key
        Layout.fillWidth: true
        visible: group.modelField
        items: group.choices()
        label: group.source.field.title
        value: group.catalog.key(group.source.value)
        onPicked: id => {
            const m = group.catalog.modelByKey(id)
            group.source.put(m ? {model: m.id, provider: m.provider} : null)
        }
    }
    Choice {
        Layout.fillWidth: true
        visible: group.modelField && items.length > 1
        items: group.pane.book.levels(group.model)
        label: group.pane.labels.effort
        value: group.source.value?.effort || ""
        onPicked: id => {
            const item = Object.assign({}, group.source.value)
            if (id) {
                item.effort = id
            } else {
                delete item.effort
            }
            group.source.put(item)
        }
    }
    Repeater {
        model: group.modelField ? [] : group.catalog.chatProviders
        RowLayout {
            id: entry
            required property var modelData
            Layout.fillWidth: true
            ProviderIcon {
                provider: entry.modelData.id
                providerColor: entry.modelData.color
            }
            Caption {
                Layout.fillWidth: true
                text: entry.modelData.name
            }
            DeskToggle {
                label: entry.modelData.name
                checked: !!group.source.value?.includes(entry.modelData.id)
                onClicked: {
                    const ids = group.source.value || []
                    const id = entry.modelData.id
                    group.source.put(checked ? ids.filter(key => key !== id) : ids.concat([id]))
                }
            }
        }
    }
}
