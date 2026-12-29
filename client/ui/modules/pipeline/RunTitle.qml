pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

GridLayout {
    id: heading

    required property var pane
    readonly property var panel: pane.panel
    readonly property var labels: pane.labels
    readonly property var card: pane.card
    readonly property var row: pane.row
    readonly property var feed: pane.feed
    readonly property var closure: feed.closure
    readonly property string project: panel.view.projectName(row?.profile)
    readonly property var branches: feed.diff?.branches || []
    readonly property string branch: branches.length === 1 && !pane.condensed ? branches[0] : ""
    readonly property string work: pane.fmt.work(card?.timing)
    readonly property bool compact: pane.condensed
    readonly property bool tiny: pane.tiny
    readonly property bool wrapTools: pane.small
    readonly property bool showProject: !tiny && (!card?.stand || pane.width >= Skin.sizes.pipelineQueue)
    readonly property bool wide: pane.width >= Skin.limits.pipelineResult
    readonly property int inset: pane.inset
    columns: 2
    columnSpacing: Skin.space.md
    rowSpacing: Skin.space.xs

    RowLayout {
        Layout.row: 0
        Layout.column: 0
        Layout.columnSpan: heading.wrapTools ? 2 : 1
        Layout.topMargin: heading.compact ? Skin.space.sm : Skin.space.lg
        Layout.leftMargin: heading.panel.detailOnly ? Skin.space.sm : heading.inset
        Layout.rightMargin: tools.visible && !heading.wrapTools ? 0 : heading.inset
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        spacing: heading.pane.small ? Skin.space.sm : Skin.space.md

        DeskButton {
            objectName: "pipeline-back"
            visible: heading.panel.detailOnly
            symbol: "back"
            description: heading.labels.pipeBack
            flatStyle: true
            onClicked: heading.panel.view.opened = false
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
            Layout.maximumWidth: Math.min(Math.ceil(implicitWidth) + 1, heading.pane.width * 0.22)
            Layout.minimumWidth: 0
            text: heading.project
            font.weight: Skin.text.medium
            color: Skin.colors.soft
        }
        Caption {
            id: taskNumber
            Layout.fillWidth: true
            Layout.maximumWidth: Math.min(Math.ceil(implicitWidth) + 1, heading.pane.width * 0.45)
            Layout.minimumWidth: 0
            text: "#" + (heading.row?.id || "")
            color: Skin.colors.accent
            font.weight: Skin.text.strong
            elide: Text.ElideMiddle
            ToolTip.visible: numberHover.hovered && taskNumber.truncated
            ToolTip.delay: Skin.motion.hint
            ToolTip.text: text
            HoverHandler {
                id: numberHover
            }
        }
        Separator {
            visible: !!heading.branch
            vertical: true
        }
        Glyph {
            visible: !!heading.branch
            name: "branch"
            size: Skin.sizes.iconDetail
            ink: Skin.colors.muted
        }
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.preferredWidth: heading.tiny ? implicitWidth : 0
            text: heading.tiny ? heading.pane.title : heading.wrapTools
                ? heading.pane.fmt.attempt(heading.row?.attempt) : heading.branch
            opacity: heading.wrapTools && !heading.tiny && truncated ? 0 : 1
            color: heading.tiny ? Skin.colors.ink : Skin.colors.muted
            font.pixelSize: heading.tiny ? Skin.text.body : Skin.text.caption
            font.weight: heading.tiny ? Skin.text.strong : Skin.text.regular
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
            visible: heading.panel.detailOnly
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
    }
    RowLayout {
        Layout.row: 1
        Layout.column: 0
        Layout.columnSpan: 2
        Layout.leftMargin: heading.inset
        Layout.rightMargin: heading.inset
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        visible: !heading.tiny
        spacing: Skin.space.lg
        Caption {
            objectName: "pipeline-title"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.maximumWidth: Math.ceil(implicitWidth) + Skin.space.micro
            text: heading.pane.title
            font.pixelSize: heading.compact ? Skin.text.pageTitle : Skin.text.resourceValue
            font.weight: Skin.text.bold
            maximumLineCount: heading.pane.shortView ? 1 : 2
            wrapMode: Text.Wrap
        }
        StateBadge {
            pane: heading.pane
            visible: !heading.wrapTools
        }
        Item { Layout.fillWidth: true }
    }
    RowLayout {
        Layout.row: 2
        Layout.column: 0
        Layout.columnSpan: heading.wrapTools ? 1 : 2
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        Layout.leftMargin: heading.inset
        Layout.rightMargin: heading.wrapTools ? 0 : heading.inset
        visible: !heading.tiny || heading.wrapTools
        spacing: Skin.space.md
        StateBadge {
            pane: heading.pane
            visible: heading.wrapTools && !heading.tiny
        }
        DeskButton {
            objectName: "pipeline-tiny-stages"
            visible: heading.tiny && heading.wrapTools
            Layout.minimumWidth: 0
            Layout.fillWidth: true
            alignLeft: true
            leftPadding: 0
            text: heading.pane.node?.label || heading.labels.pipeStages
            description: heading.labels.pipeStages
            dropdown: true
            flatStyle: true
            ink: heading.pane.fmt.stepTone(heading.pane.node?.status)
            onClicked: heading.panel.expand()
        }
        Glyph {
            visible: !heading.wrapTools
            name: "routes"
            size: Skin.sizes.iconSmall
            ink: Skin.colors.muted
        }
        Caption {
            visible: !heading.tiny
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: heading.wrapTools ? heading.work : [heading.card?.route,
                heading.pane.fmt.attempt(heading.row?.attempt), heading.work, heading.loopProgress()]
                .filter(Boolean).join("   ·   ")
            opacity: heading.wrapTools && truncated ? 0 : 1
            color: Skin.colors.muted
            font.pixelSize: heading.compact ? Skin.text.caption : Skin.text.body
        }
        DeskButton {
            objectName: "pipeline-returns"
            visible: !heading.compact && !!heading.card?.edges.some(edge => edge.back)
            symbol: "history"
            text: heading.labels.pipeReturns
            selected: heading.pane.returns
            flatStyle: true
            onClicked: heading.pane.returns = !heading.pane.returns
        }
        DeskButton {
            objectName: "pipeline-expand"
            visible: !heading.compact
            symbol: "maximize"
            flatStyle: true
            description: heading.labels.pipeExpand
            onClicked: heading.panel.expand()
        }
    }
    RowLayout {
        id: tools
        Layout.row: heading.wrapTools ? 2 : 0
        Layout.column: 1
        Layout.alignment: Qt.AlignRight
        Layout.topMargin: heading.wrapTools ? 0 : heading.compact ? Skin.space.sm : Skin.space.lg
        Layout.rightMargin: heading.inset
        spacing: Skin.space.sm
        visible: !!heading.closure

        Separator {
            vertical: true
            visible: !!heading.closure && !heading.pane.small
        }
        DeskButton {
            id: closeAction
            readonly property bool downStand: heading.closure?.kind === "down"
            readonly property string verb: downStand ? heading.labels.pipeDown : heading.labels.pipeClose
            readonly property bool pending: !!heading.closure && heading.feed.writing === heading.closure.kind
            objectName: "pipeline-action-" + (heading.closure?.kind || "unavailable")
            visible: !!heading.closure
            enabled: heading.feed.canClose || heading.feed.canStopFirst
            symbol: pending ? "" : downStand ? "trash" : "archive"
            text: pending ? (downStand ? heading.labels.pipeRemoving : heading.labels.pipeClosing) : verb
            description: pending ? text
                : heading.feed.canStopFirst ? verb + " · " + heading.labels.pipeStopFirst
                : downStand ? heading.labels.pipeDownQuestion : heading.labels.pipeCloseQuestion
            ink: pending ? Skin.colors.accent : downStand ? Skin.colors.warn : Skin.colors.soft
            opacity: pending || enabled ? 1 : Skin.sizes.disabled
            leftPadding: Skin.space.lg + (pending ? iconSize + Skin.space.sm : 0)
            rightPadding: Skin.space.lg
            hoverColor: downStand ? Qt.alpha(Skin.colors.warn, 0.12) : Skin.colors.hover
            onClicked: heading.panel.askClosure()
            Glyph {
                id: spinner
                objectName: "pipeline-closure-spinner"
                visible: closeAction.pending
                x: Skin.space.lg
                anchors.verticalCenter: parent.verticalCenter
                name: "loader"
                size: closeAction.iconSize
                ink: closeAction.ink
                RotationAnimation on rotation {
                    running: spinner.visible && Skin.motion.spin > 0
                    from: 0
                    to: 360
                    duration: Skin.motion.spin
                    loops: Animation.Infinite
                }
            }
        }
    }

    function loopProgress() {
        const progress = card?.progress
        if (!progress?.round || !progress?.maxRounds) {
            return ""
        }
        return labels.pipeCycle.replace("{current}", progress.round).replace("{total}", progress.maxRounds)
    }

    component StateBadge: Rectangle {
        id: tag
        required property var pane
        color: Qt.alpha(pane.tone, 0.12)
        radius: Skin.radius.badge
        implicitWidth: name.implicitWidth + Skin.space.xl + Skin.sizes.dot + Skin.space.sm
        implicitHeight: Skin.sizes.avatarSmall
        Layout.minimumWidth: 0
        RowLayout {
            anchors.fill: parent
            anchors.leftMargin: Skin.space.md
            anchors.rightMargin: Skin.space.md
            spacing: Skin.space.sm
            Rectangle {
                implicitWidth: Skin.sizes.dot
                implicitHeight: Skin.sizes.dot
                color: tag.pane.tone
                radius: width / 2
            }
            Caption {
                id: name
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: tag.pane.status
                color: tag.pane.tone
                font.pixelSize: Skin.text.caption
                font.weight: Skin.text.strong
            }
        }
    }
}
