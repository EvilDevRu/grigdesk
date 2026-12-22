pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: heading

    required property var pane
    readonly property var panel: pane.panel
    readonly property var labels: pane.labels
    readonly property var card: pane.card
    readonly property var row: pane.row
    readonly property var timing: card?.timing
    readonly property var branches: pane.feed.diff?.branches || []
    readonly property string branch: branches.length === 1 ? branches[0] : ""
    readonly property string work: pane.fmt.work(timing)
    readonly property bool compact: pane.condensed
    readonly property int inset: pane.inset
    spacing: Skin.space.xs

    RowLayout {
        Layout.topMargin: heading.compact ? Skin.space.sm : Skin.space.xxl
        Layout.leftMargin: heading.panel.detailOnly ? Skin.space.sm : heading.inset
        Layout.rightMargin: heading.inset
        Layout.fillWidth: true
        spacing: Skin.space.md
        DeskButton {
            objectName: "pipeline-back"
            visible: heading.panel.detailOnly
            symbol: "back"
            description: heading.labels.pipeBack
            flatStyle: true
            onClicked: heading.panel.view.opened = false
        }
        ColumnLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.sm
            RowLayout {
                Layout.fillWidth: true
                spacing: Skin.space.md
                Caption {
                    Layout.maximumWidth: heading.pane.width * 0.35
                    text: "#" + (heading.row?.id || "")
                    color: Skin.colors.accent
                    font.weight: Skin.text.strong
                }
                Caption {
                    Layout.fillWidth: heading.pane.tiny
                    Layout.minimumWidth: 0
                    Layout.maximumWidth: heading.pane.width * (heading.pane.tiny ? 1 : 0.36)
                    text: heading.pane.tiny ? heading.pane.title
                        : "·  " + heading.panel.view.projectName(heading.row?.profile)
                    color: heading.pane.tiny ? Skin.colors.ink : Skin.colors.soft
                    font.weight: heading.pane.tiny ? Skin.text.strong : Skin.text.regular
                }
                Separator {
                    visible: !!heading.branch && !heading.compact
                    vertical: true
                }
                Glyph {
                    visible: !!heading.branch && !heading.compact
                    name: "branch"
                    size: Skin.sizes.iconDetail
                    ink: Skin.colors.muted
                }
                Caption {
                    visible: !heading.pane.tiny
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: heading.compact ? "" : heading.branch
                    color: Skin.colors.muted
                    font.pixelSize: Skin.text.caption
                }
            }
            RowLayout {
                Layout.fillWidth: true
                visible: !heading.compact
                spacing: Skin.space.xl
                Caption {
                    Layout.minimumWidth: 0
                    text: heading.pane.title
                    font.weight: Skin.text.bold
                    font.pixelSize: Skin.text.resourceValue
                }
                StateBadge {
                    pane: heading.pane
                }
                Item { Layout.fillWidth: true }
            }
        }
        DeskButton {
            objectName: "pipeline-chat"
            text: heading.pane.width >= Skin.limits.pipelineResult ? heading.labels.pipeChat : ""
            description: heading.labels.pipeChat
            symbol: "chat"
            flatStyle: !text
            enabled: !heading.panel.host.context.writing
            onClicked: heading.panel.chat()
        }
        DeskButton {
            objectName: "pipeline-detail-refresh"
            visible: heading.panel.detailOnly
            flatStyle: true
            symbol: "refresh"
            description: heading.labels.reload
            onClicked: heading.pane.feed.refresh(true)
        }
    }
    Caption {
        visible: heading.compact && !heading.pane.tiny
        Layout.leftMargin: heading.inset
        Layout.rightMargin: heading.inset
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        text: heading.pane.title
        font.pixelSize: Skin.text.pageTitle
        font.weight: Skin.text.bold
        maximumLineCount: heading.pane.shortView ? 1 : 2
        wrapMode: Text.Wrap
    }

    RowLayout {
        Layout.fillWidth: true
        Layout.leftMargin: heading.inset
        Layout.rightMargin: heading.inset
        Layout.topMargin: Skin.space.xs
        spacing: Skin.space.md
        visible: !heading.pane.tiny
        Glyph {
            visible: !heading.compact
            name: "routes"
            size: Skin.sizes.iconSmall
            ink: Skin.colors.muted
        }
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: [heading.compact ? "" : heading.card?.route, heading.pane.fmt.attempt(heading.row?.attempt),
                heading.work, heading.loopProgress()].filter(Boolean).join("   ·   ")
            color: Skin.colors.muted
            font.pixelSize: heading.compact ? Skin.text.caption : Skin.text.body
        }
        StateBadge {
            pane: heading.pane
            visible: heading.compact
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
        Row {
            anchors.centerIn: parent
            spacing: Skin.space.sm
            Rectangle {
                anchors.verticalCenter: parent.verticalCenter
                width: Skin.sizes.dot
                height: width
                color: tag.pane.tone
                radius: width / 2
            }
            Caption {
                id: name
                text: tag.pane.status
                color: tag.pane.tone
                font.pixelSize: Skin.text.caption
                font.weight: Skin.text.strong
            }
        }
    }
}
