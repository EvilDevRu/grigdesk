pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

AbstractButton {
    id: button

    required property var host
    required property string kind
    readonly property var desk: host.desk
    readonly property var labels: desk.labels
    readonly property var words: desk.words
    readonly property var modelInfo: desk.controls.modelInfo
    readonly property var displayModel: modelInfo
        || (desk.controls.drafting ? null : desk.session.displayModel)
    readonly property var reply: desk.controls.reply
    readonly property var mode: modelInfo?.modes?.find(m => m.id === reply.mode)
    readonly property bool access: kind === "access"
    readonly property bool modelChoice: kind === "model"
    readonly property bool tuning: kind === "tuning"
    readonly property bool hasEffort: !!modelInfo?.efforts?.length
    readonly property bool hasSpeed: !!modelInfo?.chatSpeedModes?.length
    readonly property bool active: desk.controls.visible && desk.controls.owner === button
    readonly property color ink: access ? Skin.colors.pending
        : active ? Skin.colors.accent : modelChoice ? Skin.colors.ink : Skin.colors.soft
    readonly property string provider: displayModel?.provider || reply.modelRef?.provider || ""
    readonly property string modelName: desk.controls.drafting && !reply.modelRef
        ? desk.start.wanted || labels.auto
        : Format.modelLabel(displayModel, reply.modelRef?.model || reply.model) || labels.model
    readonly property string accessName: mode ? words.mode(mode) : reply.mode || labels.mode
    readonly property string shownEffort: reply.effort
        || (modelInfo?.efforts?.includes(modelInfo.defaultEffort) ? modelInfo.defaultEffort : "")
    readonly property string effortName: shownEffort ? words.effort(shownEffort) : labels.replyDefault
    readonly property string speedName: reply.speed ? words.speed(reply.speed) : labels.replyDefault
    readonly property bool brief: host.width < Skin.limits.responseLabels
    readonly property bool iconOnly: modelChoice ? host.slim : host.small
    readonly property bool extra: tuning && hasSpeed && hasEffort && !host.small

    Layout.fillWidth: true
    Layout.maximumWidth: Math.min(Math.ceil(implicitWidth), modelChoice ? Skin.sizes.modelSummary
        : access ? Skin.sizes.accessSummary : Skin.sizes.replySummary)
    Layout.minimumWidth: Math.min(implicitWidth, Skin.sizes.button
        + (extra ? Skin.sizes.iconButton + Skin.space.md : 0))
    implicitHeight: Skin.sizes.button
    implicitWidth: Math.max(implicitHeight, contentItem.implicitWidth + horizontalPadding * 2)
    horizontalPadding: iconOnly ? Skin.space.xs : Skin.space.compact
    visible: modelChoice || (access ? !!modelInfo?.modes?.length : hasEffort || hasSpeed)
    enabled: host.editable
    opacity: enabled ? 1 : Skin.sizes.disabled
    Accessible.name: modelChoice
        ? [labels.model, displayModel?.providerName || provider, modelName].join(" · ")
        : access ? labels.mode + " · " + accessName
        : [hasEffort ? labels.effort + " · " + words.effort(shownEffort) : "",
            hasSpeed ? labels.speed + " · " + words.speed(reply.speed) : ""].filter(Boolean).join("\n")
    ToolTip.visible: hovered
    ToolTip.delay: Skin.motion.hint
    ToolTip.text: Format.tooltip(Accessible.name)
    onClicked: desk.controls.show(button, kind, host)

    background: ActionSurface {
        control: button
        selected: button.active
    }
    contentItem: Item {
        implicitWidth: contents.implicitWidth
        implicitHeight: contents.implicitHeight
        RowLayout {
            id: contents
            width: Math.min(parent.width, implicitWidth)
            anchors.centerIn: parent
            spacing: button.iconOnly ? Skin.space.xs : Skin.space.sm

            ProviderIcon {
                objectName: button.modelChoice ? "composerProvider" : ""
                visible: button.modelChoice
                provider: button.provider
                providerColor: button.displayModel?.providerColor || ""
                size: Skin.sizes.icon
            }
            Glyph {
                visible: button.access
                name: "shield"
                ink: button.ink
            }
            ResponseIcon {
                visible: button.tuning && button.hasEffort
                kind: "effort"
                value: button.shownEffort
                ink: button.ink
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                visible: !button.iconOnly && (!button.tuning || (button.hasEffort && !button.brief))
                color: button.ink
                text: button.modelChoice ? button.modelName
                    : button.access ? button.accessName : button.effortName
            }
            Separator {
                visible: button.extra && !button.iconOnly
                vertical: true
                Layout.leftMargin: Skin.space.tiny
                Layout.rightMargin: Skin.space.tiny
            }
            ResponseIcon {
                visible: button.tuning && button.hasSpeed && (button.extra || !button.hasEffort)
                kind: "speed"
                value: button.reply.speed || ""
                ink: button.ink
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                visible: button.tuning && button.hasSpeed && !button.brief
                color: button.ink
                text: button.speedName
            }
            Glyph {
                visible: !button.host.small
                name: "arrow"
                rotation: button.active ? 180 : 0
                size: Skin.sizes.iconArrow
                ink: button.ink
            }
        }
    }
}
