pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Column {
    id: heading

    required property var pane
    readonly property var panel: pane.panel
    readonly property var labels: pane.labels
    readonly property var card: pane.card
    readonly property var row: pane.row
    readonly property var feed: pane.feed
    readonly property var closure: feed.closure
    readonly property alias dialog: menu
    readonly property string project: panel.view.projectName(row?.profile)
    readonly property bool compact: pane.condensed
    readonly property bool wide: width >= Skin.limits.pipelineHeader
    readonly property bool showProject: width >= Skin.limits.form
    readonly property bool showQueue: panel.detailOnly || panel.queueHidden
    readonly property bool pending: !!closure && feed.writing === closure.kind
    readonly property int inset: pane.headingInset

    topPadding: compact ? Skin.space.xs : Skin.space.xxl
    spacing: compact ? Skin.space.micro : Skin.space.sm

    RowLayout {
        x: heading.showQueue ? Skin.space.sm : heading.inset
        width: Math.max(0, heading.width - x - heading.inset + Skin.space.sm)
        spacing: heading.pane.small ? Skin.space.xs : Skin.space.md

        DeskButton {
            objectName: heading.panel.queueHidden ? "pipeline-show-queue" : "pipeline-back"
            visible: heading.showQueue
            symbol: heading.panel.detailOnly ? "back" : "panel"
            description: heading.labels.pipeBack
            flatStyle: true
            onClicked: {
                heading.panel.view.hideQueue = false
                if (heading.panel.detailOnly) {
                    heading.panel.view.opened = false
                }
            }
        }
        Avatar {
            visible: heading.showProject
            size: Skin.sizes.avatarGroup
            project: heading.row?.profile || ""
            title: heading.project
            icon: heading.panel.host.context.catalog.project(project)?.icon || ""
        }
        Caption {
            visible: heading.showProject
            Layout.fillWidth: true
            Layout.maximumWidth: Math.min(Math.ceil(implicitWidth) + 1, heading.width * 0.19)
            Layout.minimumWidth: 0
            text: heading.project
            color: Skin.colors.soft
        }
        Caption {
            id: taskNumber
            Layout.fillWidth: true
            Layout.maximumWidth: Math.min(Math.ceil(implicitWidth) + 1, heading.width * 0.32)
            Layout.minimumWidth: 0
            text: "#" + (heading.row?.id || "")
            color: Skin.colors.accent
            font.weight: Skin.text.medium
            elide: Text.ElideMiddle
            ToolTip.visible: numberHover.hovered && truncated
            ToolTip.delay: Skin.motion.hint
            ToolTip.text: text
            HoverHandler {
                id: numberHover
            }
        }
        Separator {
            visible: route.visible
            vertical: true
            Layout.preferredHeight: Skin.sizes.iconSmall
            Layout.leftMargin: Skin.space.sm
        }
        DeskButton {
            id: route
            visible: !heading.compact && !!text
            objectName: "pipeline-route"
            symbol: "routes"
            text: heading.card?.route || ""
            description: [heading.labels.pipeExpand, text, menu.details].filter(Boolean).join(" · ")
            flatStyle: true
            Layout.minimumWidth: 0
            Layout.maximumWidth: heading.width * 0.24
            onClicked: heading.panel.expand()
        }
        Caption {
            visible: toggle.visible
            Layout.leftMargin: Skin.space.sm
            text: heading.labels.pipeModels
            color: Skin.colors.soft
        }
        DeskToggle {
            id: toggle
            objectName: "pipeline-models"
            visible: !heading.compact
            label: heading.labels.pipeModelsHint
            compact: true
            checked: heading.panel.view.showModels
            ToolTip.visible: hovered
            ToolTip.text: label
            ToolTip.delay: Skin.motion.hint
            onClicked: heading.panel.view.showModels = !checked
        }
        Item {
            Layout.fillWidth: true
            Layout.preferredWidth: 0
        }
        DeskButton {
            objectName: "pipeline-chat"
            text: heading.wide ? heading.labels.pipeChat : ""
            description: heading.labels.pipeChat
            symbol: "chat"
            flatStyle: true
            enabled: !heading.panel.host.context.writing
            onClicked: heading.panel.chat()
        }
        DeskButton {
            objectName: "pipeline-detail-refresh"
            visible: heading.showQueue
            flatStyle: true
            symbol: "refresh"
            description: heading.labels.reload
            enabled: !heading.feed.writer.running
            onClicked: heading.feed.refresh(true)
        }
        DeskButton {
            objectName: "pipeline-stand"
            visible: !!heading.card?.stand
            enabled: !heading.feed.removing
            symbol: "detach"
            text: heading.wide ? (heading.closure?.shared ? heading.labels.pipeSharedStand
                : heading.labels.pipeStand) : ""
            description: heading.labels.pipeStand + " · " + (heading.card?.stand || "")
            flatStyle: !text
            onClicked: heading.pane.openStand()
        }
        DeskButton {
            objectName: "pipeline-more"
            description: heading.pending ? menu.pendingText : heading.labels.actions
            symbol: heading.pending ? "" : "more"
            flatStyle: true
            enabled: !heading.pending
            onClicked: menu.open()

            Glyph {
                id: spinner
                objectName: "pipeline-closure-spinner"
                visible: heading.pending
                anchors.centerIn: parent
                name: "loader"
                ink: Skin.colors.accent
                RotationAnimation on rotation {
                    running: spinner.visible && Skin.motion.spin > 0
                    from: 0
                    to: 360
                    duration: Skin.motion.spin
                    loops: Animation.Infinite
                }
            }
            RunMenu {
                id: menu
                pane: heading.pane
            }
        }
    }
    RowLayout {
        x: heading.inset
        width: Math.max(0, heading.width - 2 * x)
        spacing: Skin.space.md
        Caption {
            id: title
            objectName: "pipeline-title"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: heading.pane.title
            font.pixelSize: heading.pane.tiny ? Skin.text.label
                : heading.compact ? Skin.text.title
                : heading.wide ? Skin.text.resourceValue : Skin.text.dialogTitle
            font.weight: Skin.text.strong
            maximumLineCount: heading.pane.shortView ? 1 : 2
            wrapMode: Text.Wrap
            ToolTip.visible: titleHover.hovered && truncated
            ToolTip.text: Format.tooltip(text)
            ToolTip.delay: Skin.motion.hint
            HoverHandler {
                id: titleHover
            }
        }
        DeskButton {
            visible: heading.pane.tiny
            objectName: "pipeline-tiny-stages"
            Layout.minimumWidth: Skin.sizes.button
            Layout.maximumWidth: heading.width * 0.46
            text: heading.pane.node?.label || heading.labels.pipeStages
            description: heading.labels.pipeStages
            dropdown: true
            flatStyle: true
            ink: heading.pane.fmt.stepTone(heading.pane.node?.status)
            onClicked: heading.panel.expand()
        }
    }
}
