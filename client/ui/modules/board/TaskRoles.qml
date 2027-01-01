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
    readonly property int inset: small ? Skin.space.xs : Skin.space.compact
    readonly property int cap: small ? 3 : 4
    readonly property var extra: view.roles.slice(cap)
    readonly property var extraRole: extra.find(item => item.id === view.role)
    readonly property alias popup: more

    // Учитываем реальный шрифт и число цифр, включая скрытые счётчики.
    // Ширина «Ещё» постоянна при выборе дополнительной роли.
    readonly property bool showCounts: {
        if (!small) {
            return true
        }

        let needed = other.Layout.preferredWidth + primary.count * spacing

        for (let i = 0; i < primary.count; ++i) {
            const role = primary.itemAt(i)

            if (!role) {
                return false
            }

            needed += role.implicitWidth
        }

        return width >= needed
    }

    spacing: small ? Skin.space.micro : Skin.space.sm

    Repeater {
        id: primary
        model: tabs.view.roles.slice(0, tabs.cap)
        delegate: AbstractButton {
            id: role
            required property var modelData
            required property int index
            readonly property bool selected: tabs.view.role === modelData.id
            readonly property int titleWidth: Math.ceil(label.implicitWidth)
                + 2 * (tabs.small ? leftPadding : tabs.inset)

            objectName: "board-role-" + modelData.id
            Layout.fillWidth: tabs.small
            Layout.fillHeight: true
            Layout.preferredWidth: tabs.showCounts ? implicitWidth : titleWidth
            Layout.minimumWidth: 0
            implicitHeight: Skin.sizes.button
            implicitWidth: titleWidth + line.spacing + badge.reservedWidth
            leftPadding: tabs.small ? Skin.space.tiny : Skin.space.xs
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
                    width: Math.max(0, parent.width - 2 * tabs.inset)
                    height: Skin.sizes.emphasis
                    radius: Skin.radius.underline
                    color: Skin.colors.accent
                }
            }
            contentItem: RowLayout {
                id: line
                spacing: tabs.small ? Skin.space.xs : Skin.space.sm
                Caption {
                    id: label
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: tabs.small && role.index === 1 ? tabs.labels.boardShortMine : role.modelData.label
                    color: role.selected ? Skin.colors.accent
                        : role.hovered ? Skin.colors.ink : Skin.colors.muted
                    horizontalAlignment: Text.AlignHCenter
                    font.pixelSize: tabs.small ? Skin.text.caption : Skin.text.body
                    font.weight: Skin.text.tab
                }
                TaskCount {
                    id: badge
                    visible: tabs.showCounts
                    digits: 4
                    compact: tabs.small
                    count: tabs.view.counts[role.modelData.id]
                    selected: role.selected
                }
            }
        }
    }
    DeskButton {
        id: other
        objectName: "board-more-roles"
        Layout.fillHeight: true
        // Выбранная дополнительная роль заменяет «Ещё». Оставляем кнопке
        // одно место, чтобы её название не расталкивало основные вкладки.
        Layout.fillWidth: true
        Layout.preferredWidth: tabs.small ? Math.max(Skin.sizes.button, Math.ceil(moreSize.advanceWidth)
            + leftPadding + rightPadding + Skin.sizes.iconArrow + Skin.space.sm) : Skin.sizes.narrowField
        TextMetrics {
            id: moreSize
            text: tabs.labels.boardMore
            font: other.labelFont
        }
        Layout.maximumWidth: Skin.sizes.narrowField
        Layout.minimumWidth: 0
        alignLeft: !tabs.small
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
