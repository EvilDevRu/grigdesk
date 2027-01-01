pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: bar

    required property var panel
    readonly property var labels: panel.labels
    readonly property var view: panel.view
    readonly property var dialog: groups.popup.visible ? groups.popup : projects.popup
    readonly property var statuses: ["all"].concat(view.groups).map(id => ({
        id,
        label: panel.style.names[id] + "   " + view.count(id)
    }))

    spacing: 0

    function focusSearch() {
        search.forceActiveFocus()
        search.selectAll()
    }

    RowLayout {
        Layout.fillWidth: true
        Layout.leftMargin: Skin.space.pageInset
        Layout.rightMargin: Skin.space.md
        Layout.preferredHeight: Skin.sizes.heading
        spacing: Skin.space.xs

        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: bar.labels.pipeline
            font.pixelSize: bar.panel.width < Skin.limits.phone ? Skin.text.title : Skin.text.pageTitle
            font.weight: Skin.text.strong
        }
        DeskButton {
            objectName: "pipeline-refresh"
            symbol: "refresh"
            flatStyle: true
            description: bar.labels.reload
            enabled: !bar.panel.feed.writer.running
            onClicked: bar.panel.feed.refresh(true)
        }
        DeskButton {
            objectName: "pipeline-hide-queue"
            visible: !!bar.panel.split && !!bar.panel.showing
            enabled: !!bar.panel.detail
            symbol: "panel"
            flatStyle: true
            description: bar.labels.pipeHideQueue
            onClicked: bar.view.hideQueue = true
        }
    }
    Search {
        id: search
        objectName: "pipeline-search"
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        Layout.leftMargin: Skin.space.pageInset
        Layout.rightMargin: Skin.space.pageInset
        font.pixelSize: Skin.text.label
        placeholderText: bar.labels.pipeSearch
        clearLabel: bar.labels.clear
        text: bar.view.search
        onTextChanged: bar.view.search = text
        onAccepted: {
            if (bar.view.visible.length) {
                bar.panel.select(bar.view.visible[0])
            }
        }
    }
    RowLayout {
        Layout.fillWidth: true
        Layout.leftMargin: Skin.space.pageInset
        Layout.rightMargin: Skin.space.pageInset
        Layout.topMargin: Skin.space.row
        Layout.bottomMargin: Skin.space.xl
        spacing: Skin.space.md

        Choice {
            id: projects
            objectName: "pipeline-project"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.maximumWidth: Skin.sizes.pipelineCell
            leftPadding: Skin.space.md
            rightPadding: Skin.space.section
            popup.width: Skin.sizes.choiceWidth
            label: bar.labels.project
            value: bar.view.project
            items: bar.view.projects
            onPicked: id => bar.view.project = id
        }
        Choice {
            id: groups
            objectName: "pipeline-status"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.maximumWidth: Skin.sizes.pipelineCell
            leftPadding: Skin.space.md
            rightPadding: Skin.space.section
            popup.width: Skin.sizes.choiceWidth
            label: bar.labels.pipeStatuses
            value: bar.view.group
            items: bar.statuses
            displayText: value === "all" ? label : bar.panel.style.names[value]
            onPicked: id => bar.view.group = id
        }
        Item {
            visible: bar.width > 2 * Skin.sizes.pipelineCell + Skin.sizes.field + 2 * Skin.space.pageInset
            Layout.fillWidth: true
            Layout.preferredWidth: 0
        }
        DeskButton {
            objectName: "pipeline-sort"
            symbol: "sort"
            selected: !bar.view.recent
            implicitWidth: Skin.sizes.field
            implicitHeight: Skin.sizes.field
            outline: selected ? Skin.colors.accent : Skin.colors.line
            description: bar.view.recent ? bar.labels.pipeOlder : bar.labels.pipeNewer
            onClicked: bar.view.recent = !bar.view.recent
        }
    }
    Separator { Layout.fillWidth: true }
}
