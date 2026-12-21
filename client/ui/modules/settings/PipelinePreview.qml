pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: view
    required property var pane
    readonly property var labels: pane.labels
    readonly property bool instant: !!pane.session.value("prefs", "pipelineAutoStart")
    readonly property bool small: width < Skin.limits.panel
    readonly property var stages: [
        ["task", labels.task, labels.prefConfirmed],
        ["branch", labels.pipeline, labels.prefCreated],
        instant ? ["play", labels.prefAutoLaunch, labels.prefEnabled]
            : ["pause", labels.prefManual, labels.prefWaiting],
        ["spark", labels.prefOnStart, instant ? labels.prefInProgress : labels.prefSkipped]
    ]

    spacing: Skin.space.xl

    SettingsHint {
        symbol: "branch"
        title: view.instant ? view.labels.prefWillStart : view.labels.prefWillWait
        text: view.instant ? view.labels.prefAutomaticHint : view.labels.prefManualHint
    }
    Caption {
        Layout.fillWidth: true
        Layout.topMargin: Skin.space.md
        text: view.labels.prefOnCreate
        font.pixelSize: Skin.text.brand
        font.weight: Skin.text.strong
        wrapMode: Text.Wrap
    }

    SettingsCard {
        inset: view.small ? Skin.space.md : Skin.space.section
        GridLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            columns: view.small ? 1 : view.stages.length
            uniformCellWidths: true
            columnSpacing: 0
            rowSpacing: Skin.space.sm

            Repeater {
                model: view.stages
                GridLayout {
                    id: stage
                    required property int index
                    required property var modelData
                    readonly property bool done: index < 2 || view.instant && index === 2
                    readonly property color ink: done ? Skin.colors.ok : index === 2
                        ? Skin.colors.pending : view.instant ? Skin.colors.accent : Skin.colors.muted

                    columns: view.small ? 3 : 1
                    columnSpacing: Skin.space.md
                    rowSpacing: Skin.space.md
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    Layout.preferredWidth: 1

                    Item {
                        Layout.fillWidth: !view.small
                        implicitHeight: view.small ? Skin.sizes.button : Skin.sizes.shortRow
                        implicitWidth: implicitHeight
                        Rectangle {
                            id: mark
                            anchors.centerIn: parent
                            width: parent.height
                            height: width
                            radius: width / 2
                            color: Qt.alpha(stage.ink, 0.1)
                            border.color: Qt.alpha(stage.ink, 0.4)
                            Glyph {
                                anchors.centerIn: parent
                                name: stage.modelData[0]
                                ink: stage.ink
                                size: Skin.sizes.iconTitle
                            }
                        }
                        Rectangle {
                            visible: !view.small && stage.index < view.stages.length - 1
                            anchors.left: mark.right
                            anchors.leftMargin: Skin.space.md
                            anchors.verticalCenter: mark.verticalCenter
                            width: Math.max(0, parent.width - mark.width - 2 * Skin.space.md)
                            height: Skin.sizes.border
                            color: Qt.alpha(stage.index < 1 || view.instant ? Skin.colors.ok
                                : Skin.colors.muted, 0.45)
                            Glyph {
                                anchors.verticalCenter: parent.verticalCenter
                                anchors.right: parent.right
                                anchors.rightMargin: -Skin.space.xs
                                name: "right"
                                size: Skin.sizes.iconArrow
                                ink: stage.index < 1 || view.instant ? Skin.colors.ok : Skin.colors.muted
                            }
                        }
                    }
                    Caption {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        text: stage.modelData[1]
                        horizontalAlignment: view.small ? Text.AlignLeft : Text.AlignHCenter
                        font.weight: Skin.text.strong
                        wrapMode: Text.Wrap
                    }
                    Caption {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        text: stage.modelData[2]
                        color: stage.ink
                        font.pixelSize: Skin.text.caption
                        horizontalAlignment: view.small ? Text.AlignRight : Text.AlignHCenter
                        wrapMode: Text.Wrap
                    }
                }
            }
        }
    }
}
