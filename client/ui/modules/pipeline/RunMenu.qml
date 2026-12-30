pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Popup {
    id: menu

    required property var pane
    readonly property var labels: pane.labels
    readonly property var panel: pane.panel
    readonly property var feed: pane.feed
    readonly property var closure: feed.closure
    readonly property bool downStand: closure?.kind === "down"
    readonly property string pendingText: downStand ? labels.pipeRemoving : labels.pipeClosing
    readonly property var progress: pane.card?.progress
    readonly property string cycle: progress?.round && progress?.maxRounds
        ? labels.pipeCycle.replace("{current}", progress.round).replace("{total}", progress.maxRounds) : ""
    readonly property string details: [pane.card?.route, pane.fmt.attempt(pane.row?.attempt),
        pane.fmt.work(pane.card?.timing), cycle].filter(Boolean).join(" · ")

    width: Math.min(Skin.sizes.pipelineResult, panel.width - 2 * Skin.space.md)
    height: Math.min(content.implicitHeight + 2 * padding, panel.height - Skin.space.gutter)
    padding: Skin.space.md
    x: parent.width - width
    y: parent.height + Skin.space.xs
    margins: Skin.space.sm
    modal: true
    focus: true
    Overlay.modal: Rectangle { color: Skin.colors.menuShade }
    background: PopupSurface {}

    contentItem: Flickable {
        contentWidth: width
        contentHeight: content.implicitHeight
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: ScrollBar {}
        ColumnLayout {
            id: content
            width: parent.width
            spacing: Skin.space.xs

            Column {
                Layout.fillWidth: true
                Layout.margins: Skin.space.md
                Layout.minimumWidth: 0
                spacing: Skin.space.sm
                RunText {
                    text: [menu.panel.view.projectName(menu.pane.row?.profile),
                        "#" + (menu.pane.row?.id || "")].join(" · ")
                    heading: true
                    compact: true
                }
                RunText {
                    text: [menu.pane.status, menu.pane.node?.label,
                        menu.pane.fmt.duration(menu.pane.node?.dur)].filter(Boolean).join(" · ")
                    color: menu.pane.tone
                    compact: true
                }
                RunText {
                    text: menu.details
                    visible: !!text
                    compact: true
                }
                RunText {
                    text: (menu.feed.diff?.branches || []).join(", ")
                    color: Skin.colors.muted
                    visible: !!text
                    compact: true
                }
            }
            RowLayout {
                visible: menu.pane.condensed && !menu.pane.tiny
                Layout.fillWidth: true
                Layout.leftMargin: Skin.space.md
                Layout.rightMargin: Skin.space.md
                Caption {
                    text: menu.labels.pipeModels
                    Layout.fillWidth: true
                }
                DeskToggle {
                    objectName: "pipeline-menu-models"
                    label: menu.labels.pipeModelsHint
                    checked: menu.panel.view.showModels
                    compact: true
                    onClicked: menu.panel.view.showModels = !checked
                }
            }
            Separator {
                Layout.fillWidth: true
            }
            DeskButton {
                Layout.fillWidth: true
                flatStyle: true
                alignLeft: true
                symbol: "routes"
                text: menu.labels.pipeExpand
                onClicked: {
                    menu.close()
                    menu.panel.expand()
                }
            }
            DeskButton {
                objectName: "pipeline-action-" + (menu.closure?.kind || "unavailable")
                Layout.fillWidth: true
                visible: !!menu.closure
                enabled: menu.feed.canClose || menu.feed.canStopFirst
                alignLeft: true
                flatStyle: true
                symbol: menu.downStand ? "trash" : "archive"
                text: menu.downStand ? menu.labels.pipeDown : menu.labels.pipeClose
                description: menu.feed.canStopFirst ? text + " · " + menu.labels.pipeStopFirst
                    : menu.downStand ? menu.labels.pipeDownQuestion : menu.labels.pipeCloseQuestion
                ink: menu.downStand ? Skin.colors.warn : Skin.colors.soft
                hoverColor: menu.downStand ? Qt.alpha(Skin.colors.warn, 0.12) : Skin.colors.hover
                onClicked: {
                    menu.close()
                    menu.panel.askClosure()
                }
            }
        }
    }
}
