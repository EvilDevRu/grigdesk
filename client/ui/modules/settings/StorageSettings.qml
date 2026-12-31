pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: view

    required property var pane
    readonly property var labels: pane.labels
    readonly property var session: pane.session
    readonly property var job: pane.storage
    readonly property int tab: pane.tab
    readonly property var projects: settings.page.items || []
    readonly property var selected: projects.find(p => p.id === job.project) || projects[0]
    readonly property var inventory: summary.page.info?.inventory
    readonly property var usage: inventory?.projects?.find(p => p.id === selected?.id)
    readonly property var fields: pane.fields.filter(field => field.resource === "storage")

    spacing: Skin.space.lg

    // Проект меняет только адрес строк. Квоты ранее выбранных проектов
    // остаются в общем черновике до применения или явной отмены.
    function quotaFields() {
        if (!selected) {
            return []
        }
        const id = selected.id
        const rows = pane.book.group("storage", 2, "storage", [
            ["projectGiB/" + id, "prefStorageProject", "number", "prefStorageProjectHint", 0, 1000000],
            ["runGiB/" + id, "prefStorageRun", "number", "prefStorageRunHint", 0, 1000000]
        ])
        return rows.map(row => Object.assign(row, {owner: selected.title || id, entity: id}))
    }

    SettingsResource {
        id: settings
        pane: view.pane
        resource: "storage"
        guidance: problem === "prefStorageUnavailable"
    }
    SettingsResource {
        id: summary
        requested: settings.ready && view.tab !== 1
        pane: view.pane
        resource: "storageSummary"
    }
    Loader {
        active: settings.ready && view.tab === 0
        visible: active
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        sourceComponent: StorageOverview {
            pane: view.pane
            summary: summary.page.info
        }
    }

    SettingsHint {
        visible: settings.ready && view.tab === 1
        subtle: true
        text: view.labels.prefStorageSchedule
    }
    ColumnLayout {
        visible: settings.ready && view.tab !== 0
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        spacing: 0
        Repeater {
            model: view.fields
            SettingRow {
                required property var modelData
                field: modelData
                pane: view.pane
                inputWidth: Skin.sizes.narrowField
            }
        }
    }
    SettingsHint {
        visible: settings.ready && view.tab === 2 && !view.projects.length
        text: view.labels.prefStorageNoProject
    }
    SettingsCard {
        visible: settings.ready && view.tab === 2 && !!view.selected
        spacing: Skin.space.sm

        GridLayout {
            Layout.fillWidth: true
            columns: view.width < Skin.limits.boardCompact ? 1 : 2
            columnSpacing: Skin.space.lg
            rowSpacing: Skin.space.sm
            Caption {
                Layout.fillWidth: true
                font.weight: Skin.text.strong
                font.pixelSize: Skin.text.label
                text: view.labels.prefStorageQuotas
                wrapMode: Text.Wrap
            }
            Choice {
                objectName: "storageProject"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Layout.maximumWidth: parent.columns === 1 ? Infinity : Skin.sizes.settingsChoice
                label: view.labels.project
                items: view.projects.map(p => ({id: p.id, label: p.title || p.id}))
                value: view.selected?.id || ""
                onPicked: id => view.job.project = id
            }
        }
        SettingsDetail {
            visible: !!view.usage && !view.inventory?.stale
            title: view.labels.prefStorageUsed
            value: view.job.size(view.usage?.bytes)
        }
        Repeater {
            model: view.tab === 2 ? view.quotaFields() : []
            SettingRow {
                required property var modelData
                required property int index
                field: modelData
                pane: view.pane
                divider: index === 0
                inputWidth: Skin.sizes.narrowField
            }
        }
    }
}
