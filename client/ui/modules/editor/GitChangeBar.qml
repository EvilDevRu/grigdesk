import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: bar

    required property var menu
    required property var list
    readonly property var selection: menu.selection
    readonly property var operations: menu.actions
    readonly property var session: operations.session
    readonly property var labels: session.labels
    property bool filtering: false

    visible: operations.git.tab === "changes" && (filtering || !!selection.count || !!operations.backup)
    spacing: Skin.space.xs

    onFilteringChanged: {
        if (filtering) {
            filterField.forceActiveFocus()
        } else {
            selection.query = ""
        }
    }

    RowLayout {
        visible: bar.filtering
        Layout.fillWidth: true
        spacing: Skin.space.xs
        Search {
            id: filterField
            objectName: "editor-change-filter"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            placeholderText: bar.labels.editorFilter
            clearLabel: bar.labels.clear
            text: selection.query
            onTextChanged: selection.query = text
            onAccepted: list.forceActiveFocus()
        }
        DeskButton {
            objectName: "editor-collapse-all"
            flatStyle: true
            symbol: "collapse"
            description: bar.labels.editorCollapseAll
            onClicked: selection.foldAll(true)
        }
        DeskButton {
            objectName: "editor-expand-all"
            flatStyle: true
            symbol: "expand"
            description: bar.labels.editorExpandAll
            onClicked: selection.foldAll(false)
        }
    }
    RowLayout {
        visible: !!selection.count
        Layout.fillWidth: true
        spacing: Skin.space.xs
        Caption {
            objectName: "editor-selected-count"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: bar.labels.editorSelected.replace("{count}", selection.count)
            color: Skin.colors.accent
            font.weight: Skin.text.strong
        }
        DeskButton {
            objectName: "editor-selected-index"
            flatStyle: true
            enabled: !bar.session.writing
            symbol: selection.chosen?.section === "staged" ? "minus"
                : selection.chosen?.section === "conflicts" ? "check" : "plus"
            description: bar.labels[operations.indexLabel(selection.chosen?.section)]
            onClicked: operations.index(selection.chosen)
        }
        DeskButton {
            objectName: "editor-selected-discard"
            visible: !!selection.chosen?.discardable
            enabled: !bar.session.writing
            flatStyle: true
            symbol: "undo"
            description: bar.labels.editorDiscardChanges
            onClicked: operations.preview(selection.chosen, "discard")
        }
        DeskButton {
            objectName: "editor-selected-more"
            flatStyle: true
            symbol: "more"
            description: bar.labels.editorChangeActions
            onClicked: menu.show(this)
        }
        DeskButton {
            objectName: "editor-selected-clear"
            flatStyle: true
            symbol: "close"
            description: bar.labels.editorUnselect
            onClicked: selection.clear()
        }
    }
    DeskButton {
        objectName: "editor-restore"
        visible: !!operations.backup && !selection.count
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        flatStyle: true
        symbol: "undo"
        ink: Skin.colors.accent
        text: bar.labels.editorRestore + " · " + (operations.backup?.paths.length || 0)
        description: bar.labels.editorRecoveryHint
        enabled: !bar.session.writing
        onClicked: operations.restore()
    }
}
