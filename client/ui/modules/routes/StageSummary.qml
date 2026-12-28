pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: summary
    required property var panel
    required property bool compact
    readonly property var labels: panel.labels
    readonly property var view: panel.view
    readonly property var node: view.node
    readonly property bool narrow: width < Skin.limits.boardTable
    readonly property bool expanded: panel.screen === "stage"
    spacing: Skin.space.xs
    RowLayout {
        Layout.fillWidth: true
        Layout.topMargin: summary.compact ? Skin.space.xs : Skin.space.md
        spacing: Skin.space.md
        Glyph {
            visible: !!summary.node
            name: summary.node ? summary.view.symbol(summary.node) : ""
            ink: summary.node ? summary.view.roleTone(summary.node) : Skin.colors.muted
        }
        Caption {
            objectName: "route-step-title"
            Layout.minimumWidth: 0
            text: summary.node?.label || ""
            font.weight: Skin.text.bold
            font.pixelSize: Skin.text.label
            wrapMode: summary.expanded ? Text.Wrap : Text.NoWrap
        }
        Caption {
            text: " ·  " + summary.view.executor(summary.node)
            color: Skin.colors.muted
        }
        Item { Layout.fillWidth: true }
        Caption {
            visible: !summary.narrow
            color: Skin.colors.muted
            text: summary.labels.routeStage.replace("{index}", summary.node?.order || 0)
                .replace("{total}", summary.view.nodes.length)
        }
        DeskButton {
            objectName: "route-step-details"
            visible: !summary.expanded
            symbol: "info"
            flatStyle: true
            description: summary.labels.routeOpenStep
            onClicked: summary.panel.screen = "stage"
        }
    }
    Caption {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        text: summary.view.description(summary.node)
        maximumLineCount: summary.expanded ? 10000 : summary.compact ? 1 : 2
        wrapMode: Text.Wrap
        color: Skin.colors.soft
    }
    Flow {
        id: shortcuts
        visible: !summary.expanded
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        spacing: Skin.space.xs
        Repeater {
            model: summary.expanded ? [] : summary.view.outcomes.slice(0, 2)
            DeskButton {
                required property int index
                required property var modelData
                objectName: "route-outcome-" + index
                readonly property bool link: summary.view.named.has(modelData.target)
                readonly property bool back: modelData.action === "rewind"
                width: Math.min(implicitWidth, summary.narrow ? shortcuts.width
                    : (shortcuts.width - Skin.space.md - (more.visible ? more.implicitWidth : 0)) / 2)
                text: summary.view.condition(modelData) + "    →    " + summary.view.destination(modelData)
                description: text + (modelData.reset?.length ? "\n" + summary.labels.routeReset + " · "
                    + modelData.reset.map(id => summary.view.target(id)).join(", ") : "")
                flatStyle: true
                leftPadding: 0
                symbol: back ? "undo" : link ? "check" : "finished"
                ink: back ? Skin.colors.accent : link ? Skin.colors.ok : Skin.colors.soft
                onClicked: {
                    if (link) {
                        summary.view.choose(modelData.target)
                    } else {
                        summary.panel.screen = "stage"
                    }
                }
            }
        }
        DeskButton {
            id: more
            objectName: "route-more-exits"
            visible: summary.view.outcomes.length > 2
            text: summary.labels.routeMoreExits.replace("{count}", summary.view.outcomes.length - 2)
            flatStyle: true
            ink: Skin.colors.accent
            onClicked: summary.panel.screen = "stage"
        }
        Caption {
            visible: !summary.view.outcomes.length
            text: summary.labels.routeNoExit
            color: Skin.colors.muted
        }
    }
}
