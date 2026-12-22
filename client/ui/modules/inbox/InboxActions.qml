pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: actions
    required property InboxState controller
    required property bool compact
    required property bool shortView
    readonly property var labels: controller.labels
    readonly property int selected: controller.selection.length
    readonly property bool all: selected === controller.pending.length

    spacing: shortView ? Skin.space.xs : Skin.space.row

    RowLayout {
        Layout.fillWidth: true
        spacing: Skin.space.sm
        Caption {
            objectName: "inbox-selected"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: actions.labels.inboxSelected.replace("{count}", actions.selected)
                .replace("{total}", actions.controller.pending.length)
            font.weight: Skin.text.strong
            color: Skin.colors.soft
        }
        DeskButton {
            objectName: "inbox-all"
            Layout.minimumWidth: 0
            enabled: !actions.controller.blocked
            text: actions.all ? actions.labels.inboxDeselect : actions.labels.inboxSelectAll
            flatStyle: true
            ink: Skin.colors.accent
            onClicked: actions.controller.selection = actions.all ? [] : actions.controller.pending.slice()
        }
    }
    Search {
        id: note
        objectName: "inbox-note"
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        enabled: !!actions.selected && !actions.controller.locked
        clearLabel: actions.labels.clear
        searchIcon: false
        maximumLength: 2000
        placeholderText: actions.labels.inboxNote
        text: actions.controller.note
        onTextChanged: actions.controller.note = text
    }
    RowLayout {
        Layout.fillWidth: true
        spacing: Skin.space.row
        Item {
            visible: !actions.compact
            Layout.fillWidth: true
        }
        DeskButton {
            objectName: "inbox-dismiss"
            Layout.fillWidth: actions.compact
            Layout.minimumWidth: 0
            enabled: !actions.controller.blocked && !!actions.selected
            text: actions.labels.inboxDismiss
            onClicked: actions.controller.ask("dismiss")
        }
        DeskButton {
            objectName: "inbox-task"
            Layout.fillWidth: actions.compact
            Layout.minimumWidth: 0
            primary: true
            enabled: !actions.controller.blocked && !!actions.selected
            text: actions.controller.writing ? actions.labels.inboxWorking : actions.labels.inboxTask
            onClicked: actions.controller.ask("task")
        }
    }
}
