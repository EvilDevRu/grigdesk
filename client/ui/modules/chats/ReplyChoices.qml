pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: group
    required property var desk
    required property string kind
    required property var choices
    required property string value
    readonly property var labels: desk.labels
    readonly property bool effort: kind === "effort"
    readonly property var primary: mainChoices()
    readonly property var extra: choices.filter(k => !primary.includes(k))
    readonly property bool tight: width < Skin.limits.form
    property bool expanded: false

    signal picked(string value)

    spacing: Skin.space.sm

    /**
     * У конкретной модели может быть свой набор уровней. Если вариантов много,
     * оставляем четыре основных на виду и даём раскрыть все остальные.
     */
    function mainChoices() {
        if (!effort || choices.length <= 4) {
            return choices
        }
        const common = ["low", "medium", "high", "max"].filter(k => choices.includes(k))
        const rest = choices.filter(k => !common.includes(k))
        return common.concat(rest).slice(0, 4)
    }

    RowLayout {
        Layout.fillWidth: true
        spacing: Skin.space.xs
        Caption {
            Layout.fillWidth: true
            text: group.effort ? group.labels.effort : group.labels.speed
            font.pixelSize: Skin.text.label
            font.weight: Skin.text.strong
        }
        DeskButton {
            objectName: group.kind + "-default"
            flatStyle: true
            selected: !group.value
            iconSize: Skin.sizes.iconDetail
            symbol: group.value ? "undo" : "check"
            text: group.labels.defaults
            description: (group.effort ? group.labels.effort : group.labels.speed) + " · " + text
            font.pixelSize: Skin.text.caption
            onClicked: group.picked("")
        }
    }

    component Segment: AbstractButton {
        id: segment
        required property string modelData
        readonly property bool selected: group.value === modelData

        objectName: group.kind + "-" + modelData
        Layout.fillWidth: true
        Layout.preferredWidth: Skin.sizes.button
        implicitHeight: Skin.sizes.button
        horizontalPadding: Skin.space.xs
        text: group.effort ? group.desk.words.effort(modelData) : group.desk.words.speed(modelData)
        Accessible.role: Accessible.RadioButton
        Accessible.checked: selected
        Accessible.name: text
        ToolTip.visible: hovered && name.truncated
        ToolTip.text: text
        ToolTip.delay: Skin.motion.hint
        onClicked: group.picked(modelData)

        background: ActionSurface {
            control: segment
            selected: segment.selected
            color: segment.selected ? Skin.colors.bubble
                : highlighted ? Skin.colors.hover : "transparent"
            border.width: focused || segment.selected ? Skin.sizes.border : 0
            border.color: focused ? Skin.colors.accent : Skin.colors.editorLine
        }
        contentItem: Item {
            RowLayout {
                id: content
                width: Math.min(implicitWidth, parent.width)
                anchors.centerIn: parent
                spacing: Skin.space.sm
                ResponseIcon {
                    kind: group.kind
                    value: segment.modelData
                    ink: name.color
                    visible: segment.width > Skin.sizes.button * 2
                }
                Caption {
                    id: name
                    Layout.fillWidth: true
                    color: segment.selected ? Skin.colors.accent : Skin.colors.soft
                    font.weight: segment.selected ? Skin.text.strong : Skin.text.regular
                    text: segment.text
                }
            }
        }
    }

    Rectangle {
        Layout.fillWidth: true
        radius: Skin.radius.card
        color: Skin.colors.base
        border.color: Skin.colors.line
        border.width: Skin.sizes.border
        implicitHeight: segments.implicitHeight + Skin.space.xs * 2

        ColumnLayout {
            id: segments
            width: parent.width - Skin.space.xs * 2
            x: Skin.space.xs
            y: Skin.space.xs
            spacing: Skin.space.xs
            RowLayout {
                Layout.fillWidth: true
                spacing: Skin.space.micro
                GridLayout {
                    Layout.fillWidth: true
                    columns: group.tight && group.primary.length > 2
                        ? group.effort ? 2 : 1 : Math.max(1, group.primary.length)
                    columnSpacing: Skin.space.micro
                    rowSpacing: Skin.space.micro
                    Repeater {
                        model: group.primary
                        Segment {}
                    }
                }
                DeskButton {
                    objectName: "moreEfforts"
                    visible: !!group.extra.length
                    flatStyle: true
                    symbol: "more"
                    description: group.labels.replyMore
                    selected: group.expanded || group.extra.includes(group.value)
                    onClicked: group.expanded = !group.expanded
                }
            }
            GridLayout {
                visible: group.expanded && !!group.extra.length
                Layout.fillWidth: true
                columns: group.tight ? 1 : 2
                columnSpacing: Skin.space.micro
                rowSpacing: Skin.space.micro
                Repeater {
                    model: group.extra
                    Segment {}
                }
            }
        }
    }
    Caption {
        visible: !group.effort && group.choices.some(k => k === "fast" || k === "ultrafast")
        Layout.fillWidth: true
        text: group.labels.replyQuota
        color: Skin.colors.muted
        font.pixelSize: Skin.text.caption
        wrapMode: Text.Wrap
        elide: Text.ElideNone
    }
}
