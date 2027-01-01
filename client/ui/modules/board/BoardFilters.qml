pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

BoardPopup {
    id: pane
    required property var board
    readonly property var labels: board.labels
    readonly property var view: board.view
    readonly property var flags: [
        {
            key: "favorites",
            label: labels.boardFavorites,
            available: view.canFilterFavorites
        },
        {
            key: "fresh",
            label: labels.boardFresh,
            available: view.canFilterFresh
        },
        {
            key: "overdue",
            label: labels.boardOverdue,
            available: true
        }
    ]

    contentItem: ColumnLayout {
        spacing: Skin.space.md
        RowLayout {
            Caption {
                Layout.fillWidth: true
                text: pane.labels.boardFilters
                font.weight: Skin.text.strong
            }
            DeskButton {
                objectName: "board-reset"
                text: pane.labels.boardReset
                flatStyle: true
                ink: Skin.colors.accent
                onClicked: pane.view.resetFilters()
            }
        }
        Flickable {
            Layout.fillWidth: true
            Layout.fillHeight: true
            implicitHeight: choices.implicitHeight
            contentHeight: choices.height
            boundsBehavior: Flickable.StopAtBounds
            clip: true
            ScrollBar.vertical: ScrollBar {}
            ColumnLayout {
                id: choices
                width: parent.width
                spacing: Skin.space.sm
                Choice {
                    objectName: "board-project-filter"
                    Layout.fillWidth: true
                    label: pane.labels.project
                    items: pane.view.choices
                    value: pane.view.project
                    displayText: currentIndex < 0 ? pane.labels.boardProjectLost : currentText
                    onPicked: id => pane.view.project = id
                }
                Choice {
                    objectName: "board-status-filter"
                    Layout.fillWidth: true
                    label: pane.labels.boardStatus
                    items: [{id: "", label: pane.labels.boardAllStatuses}].concat(pane.view.lanes)
                    value: pane.view.status
                    onPicked: id => pane.view.status = id
                }
                Choice {
                    objectName: "board-sort-filter"
                    Layout.fillWidth: true
                    label: pane.labels.boardSort
                    items: pane.view.sorts
                    value: pane.view.sort
                    onPicked: id => pane.view.sort = id
                }
                Repeater {
                    model: pane.flags
                    delegate: RowLayout {
                        id: option
                        required property var modelData
                        Caption {
                            Layout.fillWidth: true
                            text: option.modelData.label
                        }
                        DeskToggle {
                            objectName: "board-toggle-" + option.modelData.key
                            label: option.modelData.label
                            checked: pane.view[option.modelData.key]
                            enabled: option.modelData.available
                            onClicked: pane.view[option.modelData.key] = !checked
                        }
                    }
                }
            }
        }
        Separator { Layout.fillWidth: true }
        RowLayout {
            DeskButton {
                symbol: "refresh"
                flatStyle: true
                enabled: !pane.view.feed.showLoading
                text: pane.labels.reload
                onClicked: pane.view.feed.refresh()
            }
            Item { Layout.fillWidth: true }
            DeskButton {
                objectName: "board-close-filters"
                primary: true
                text: pane.labels.boardApply
                onClicked: pane.close()
            }
        }
    }
}
