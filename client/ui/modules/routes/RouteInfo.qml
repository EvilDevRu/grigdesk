pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

RouteForm {
    id: info
    readonly property bool step: panel.screen === "stage"
    readonly property var node: view.node
    heading: step ? labels.routeOpenStep : labels.routeEnv
    description: step ? view.row?.title || "" : view.intro
    cancelText: labels.panelBack
    fields: [
        ColumnLayout {
            visible: !info.step
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.lg
            Repeater {
                model: info.view.fields
                delegate: RowLayout {
                    required property var modelData
                    Layout.fillWidth: true
                    spacing: Skin.space.md
                    Glyph {
                        name: modelData[0]
                        ink: Skin.colors.accent
                    }
                    Paragraph {
                        text: modelData[1] + "   ·   " + modelData[2]
                    }
                }
            }
            Paragraph {
                visible: !info.feed.book?.legacy
                text: info.labels.routeProfileSource + "   ·   "
                    + (info.feed.book?.source.mode === "editor" ? info.labels.routeFromEditor
                        : info.labels.routeFromFile)
            }
            Paragraph {
                text: info.labels.routeSetupNote
                color: Skin.colors.muted
            }
            Separator { Layout.fillWidth: true }
            Paragraph {
                text: info.labels.routeProjectCommands
                font.weight: Skin.text.bold
                font.pixelSize: Skin.text.label
            }
            Paragraph {
                text: info.view.commands.map(command => command.label || command.id).join("\n")
                    || info.labels.routeNoCommand
            }
        },
        ColumnLayout {
            visible: info.step
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.lg
            StageSummary {
                panel: info.panel
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                compact: false
            }
            Paragraph {
                visible: !!info.node?.command
                text: info.labels.routeCurrentCommand + "   ·   " + info.view.command(info.node)
            }
            Paragraph {
                visible: !!info.view.access(info.node)
                text: info.labels.routeAccess + "   ·   " + info.view.access(info.node)
            }
            Paragraph {
                visible: !!info.view.row?.loop
                text: info.labels.routeLoop + "   ·   " + info.view.target(info.view.row?.loop?.lead)
                    + "   ↔   " + info.view.target(info.view.row?.loop?.worker)
            }
            Paragraph {
                visible: info.node?.scope === "bootstrap"
                text: info.labels.routeBootstrap
            }
            Separator { Layout.fillWidth: true }
            Paragraph {
                text: info.view.outcomes.length ? info.labels.routeExits : info.labels.routeNoExit
                font.weight: Skin.text.bold
            }
            Repeater {
                model: info.view.outcomes
                delegate: ColumnLayout {
                    id: path
                    required property var modelData
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    spacing: Skin.space.xs
                    RowLayout {
                        Layout.fillWidth: true
                        spacing: Skin.space.md
                        Paragraph {
                            text: info.view.condition(path.modelData) + "   →   "
                                + info.view.destination(path.modelData)
                            font.weight: Skin.text.strong
                        }
                        DeskButton {
                            visible: info.view.named.has(path.modelData.target)
                            symbol: path.modelData.action === "rewind" ? "undo" : "forward"
                            description: info.view.destination(path.modelData)
                            flatStyle: true
                            onClicked: info.view.choose(path.modelData.target)
                        }
                    }
                    Paragraph {
                        visible: !!path.modelData.reset?.length
                        text: info.labels.routeReset + " · "
                            + (path.modelData.reset || []).map(id => info.view.target(id)).join(", ")
                        color: Skin.colors.muted
                    }
                }
            }
        }
    ]
}
