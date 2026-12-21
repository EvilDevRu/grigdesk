pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: bar
    required property var session
    readonly property var labels: session.labels
    readonly property bool narrow: width < Skin.limits.videoHeader
    required property bool shortWindow
    readonly property bool stepsOnly: narrow && shortWindow && session.step !== 0
    readonly property int inset: narrow ? Skin.space.lg : Skin.space.section
    signal newMeeting()

    implicitHeight: !narrow ? Skin.sizes.heading
        : stepsOnly ? Skin.sizes.navigation : Skin.sizes.bar + Skin.sizes.navigation
    color: Skin.colors.side

    RowLayout {
        visible: !bar.stepsOnly
        x: bar.inset
        width: bar.width - x * 2
        height: bar.narrow ? Skin.sizes.bar : bar.height
        spacing: Skin.space.lg

        Glyph {
            name: "video"
            size: Skin.sizes.iconTitle
            ink: Skin.colors.accent
        }
        Caption {
            text: bar.labels.video
            font.pixelSize: Skin.text.panelTitle
            font.weight: Skin.text.bold
        }
        Separator {
            visible: !bar.narrow
            Layout.leftMargin: Skin.space.md
            Layout.preferredHeight: Skin.sizes.videoStep
            vertical: true
        }
        Item {
            id: anchor
            Layout.fillWidth: true
        }
        DeskButton {
            objectName: "videoNew"
            visible: bar.session.queue.started || (!bar.session.demo && bar.session.queue.parts.length)
            enabled: !bar.session.target.writing
            symbol: "plus"
            text: bar.narrow ? "" : bar.labels.videoNew
            description: bar.labels.videoNew
            flatStyle: bar.narrow
            onClicked: bar.newMeeting()
        }
    }

    Separator {
        width: parent.width
        anchors.bottom: parent.bottom
    }

    RowLayout {
        x: bar.narrow ? bar.inset : bar.inset + anchor.x
        y: bar.narrow && !bar.stepsOnly ? Skin.sizes.bar : 0
        width: bar.narrow ? bar.width - x * 2 : Math.min(anchor.width, implicitWidth)
        height: bar.height - y
        spacing: bar.narrow ? Skin.space.sm : Skin.space.lg

        Repeater {
            model: [bar.labels.videoRecord, bar.labels.videoReview, bar.labels.videoTasks]

            RowLayout {
                id: tab
                required property int index
                required property string modelData
                readonly property bool active: bar.session.step === index
                readonly property bool done: index < bar.session.step
                Layout.fillHeight: true
                Layout.fillWidth: true
                spacing: bar.narrow ? Skin.space.xs : Skin.space.sm

                Separator {
                    visible: tab.index > 0
                    Layout.preferredWidth: bar.narrow ? Skin.space.md : Skin.sizes.videoStepArrow
                    color: tab.index <= bar.session.step
                        ? Qt.alpha(Skin.colors.accent, 0.4) : Skin.colors.line
                }
                AbstractButton {
                    id: button
                    objectName: "videoStep" + tab.index
                    Layout.fillHeight: true
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    implicitWidth: line.implicitWidth + Skin.space.md
                    enabled: tab.index === 0 || bar.session.queue.ready
                    Accessible.name: tab.modelData
                    onClicked: bar.session.go(tab.index)
                    background: ActionSurface {
                        control: button
                        radius: 0
                        Rectangle {
                            anchors.bottom: parent.bottom
                            width: parent.width
                            height: Skin.sizes.emphasis
                            visible: tab.active
                            color: Skin.colors.accent
                        }
                    }
                    contentItem: RowLayout {
                        id: line
                        spacing: bar.narrow ? Skin.space.sm : Skin.space.row
                        Rectangle {
                            Layout.preferredWidth: Skin.sizes.videoStep
                            Layout.preferredHeight: Skin.sizes.videoStep
                            radius: width / 2
                            color: tab.active ? Skin.colors.accent
                                : tab.done ? Qt.alpha(Skin.colors.ok, 0.14) : "transparent"
                            border.color: tab.active || tab.done ? "transparent" : Skin.colors.muted
                            Caption {
                                anchors.centerIn: parent
                                text: tab.index + 1
                                visible: !tab.done
                                font.weight: Skin.text.bold
                                font.pixelSize: Skin.text.caption
                                color: tab.active ? Skin.colors.accentInk : Skin.colors.muted
                            }
                            Glyph {
                                anchors.centerIn: parent
                                name: "check"
                                visible: tab.done
                                ink: Skin.colors.ok
                                size: Skin.sizes.iconSmall
                            }
                        }
                        Caption {
                            Layout.fillWidth: true
                            Layout.minimumWidth: 0
                            text: tab.modelData
                            font.pixelSize: bar.narrow ? Skin.text.body : Skin.text.label
                            font.weight: tab.active ? Skin.text.bold : Skin.text.regular
                            color: tab.active ? Skin.colors.accent
                                : tab.done ? Skin.colors.soft : Skin.colors.muted
                        }
                    }
                }
            }
        }
    }
}
