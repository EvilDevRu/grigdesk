pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

RowLayout {
    id: tabs
    required property var board
    readonly property var view: board.view
    readonly property var labels: board.labels
    readonly property bool small: board.width < Skin.limits.boardCompact + Skin.sizes.taskStatus
    readonly property int cap: small ? 3 : 4
    readonly property var extra: view.roles.slice(cap)
    readonly property var extraRole: extra.find(item => item.id === view.role)
    readonly property alias popup: more
    spacing: small ? Skin.space.micro : Skin.space.sm

    Repeater {
        model: tabs.view.roles.slice(0, tabs.cap)
        delegate: AbstractButton {
            id: role
            required property var modelData
            required property int index
            readonly property bool selected: tabs.view.role === modelData.id
            objectName: "board-role-" + modelData.id
            Layout.fillWidth: tabs.small
            Layout.minimumWidth: 0
            implicitHeight: Skin.sizes.button
            implicitWidth: contentItem.implicitWidth + Skin.space.panel
            leftPadding: Skin.space.xs
            rightPadding: leftPadding
            Accessible.name: modelData.label
            Accessible.checked: selected
            onClicked: tabs.view.role = modelData.id
            background: ActionSurface {
                control: role
                Rectangle {
                    visible: role.selected
                    anchors.bottom: parent.bottom
                    anchors.horizontalCenter: parent.horizontalCenter
                    width: parent.width - Skin.space.md
                    height: Skin.sizes.emphasis
                    radius: Skin.radius.underline
                    color: Skin.colors.accent
                }
            }
            contentItem: RowLayout {
                spacing: Skin.space.sm
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: tabs.small && role.index === 1 ? tabs.labels.boardShortMine : role.modelData.label
                    color: role.selected ? Skin.colors.accent
                        : role.hovered ? Skin.colors.ink : Skin.colors.muted
                    horizontalAlignment: Text.AlignHCenter
                    font.pixelSize: tabs.small ? Skin.text.caption : Skin.text.body
                    font.weight: role.selected ? Skin.text.strong : Skin.text.regular
                }
                TaskCount {
                    visible: !tabs.small || role.selected && tabs.board.width >= Skin.limits.narrowBar
                    count: tabs.view.counts[role.modelData.id]
                    selected: role.selected
                }
            }
        }
    }
    DeskButton {
        id: other
        objectName: "board-more-roles"
        Layout.maximumWidth: tabs.small ? tabs.board.width * 0.29 : Skin.sizes.narrowField
        symbol: ""
        text: tabs.extraRole?.label || tabs.labels.boardMore
        description: text
        dropdown: true
        selected: !!tabs.extraRole
        flatStyle: true
        font.pixelSize: tabs.small ? Skin.text.caption : Skin.text.body
        onClicked: more.show(other)
    }
    Item {
        visible: !tabs.small
        Layout.fillWidth: true
    }
    BoardPopup {
        id: more
        targetWidth: Skin.sizes.taskColumn
        contentItem: ColumnLayout {
            spacing: Skin.space.xs
            Repeater {
                model: tabs.extra
                delegate: DeskButton {
                    required property var modelData
                    objectName: "board-role-" + modelData.id
                    Layout.fillWidth: true
                    flatStyle: true
                    alignLeft: true
                    selected: modelData.id === tabs.view.role
                    text: modelData.label + "   " + tabs.view.counts[modelData.id]
                    onClicked: {
                        tabs.view.role = modelData.id
                        more.close()
                    }
                }
            }
        }
    }
}
