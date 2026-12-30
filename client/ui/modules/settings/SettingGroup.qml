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
    readonly property var entry: modelField ? catalog.modelByKey(catalog.key(source.value)) : null
    readonly property var model: source.field.requiresCapability === "untrustedText"
        && !entry?.untrustedText ? null : entry

    spacing: Skin.space.md

    // У плагина одна атомарная настройка. Возврат параметра к умолчанию
    // удаляет только его ключ и сохраняет второй параметр и исходную пару.
    function setParameter(key, value) {
        const next = Object.assign({}, source.value)
        if (value) {
            next[key] = value
        } else {
            delete next[key]
        }
        source.put(next)
    }

    Loader {
        active: group.modelField
        visible: active
        Layout.fillWidth: true
        sourceComponent: SettingModel {
            source: group.source
        }
    }
    component Parameter: RowLayout {
        id: parameter
        required property string key
        required property string title
        required property var items
        readonly property string value: group.source.value?.[key] || ""

        Layout.fillWidth: true
        spacing: Skin.space.lg
        Caption {
            Layout.fillWidth: true
            text: parameter.title
            color: Skin.colors.soft
        }
        Choice {
            objectName: "pref-" + group.source.key + "-" + parameter.key
            Layout.preferredWidth: Math.min(group.source.inputWidth, group.width * 0.6)
            label: parameter.title
            items: parameter.items
            value: parameter.value
            onPicked: id => group.setParameter(parameter.key, id)
        }
    }
    Parameter {
        key: "effort"
        title: group.pane.labels.effort
        items: group.pane.book.levels(group.model)
        visible: group.modelField && (!!value || items.length > 1)
    }
    Parameter {
        id: speed
        key: "speed"
        title: group.pane.labels.speed
        items: group.pane.book.speeds(group.model)
        visible: group.modelField && !!group.source.field.supportsSpeed
            && group.pane.book.showSpeed(items, value)
    }
    Caption {
        readonly property bool unavailable: group.pane.book.unavailableSpeed(speed.items, speed.value)
        Layout.fillWidth: true
        visible: speed.visible
        text: unavailable ? group.pane.labels.prefSpeedUnavailable : group.pane.labels.prefTitleSpeedHint
        color: unavailable ? Skin.colors.warn : Skin.colors.muted
        wrapMode: Text.Wrap
        elide: Text.ElideNone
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
